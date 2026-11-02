import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { HttpError } from '../http/get-json.js';
import { groqAuth, groqUrl } from './groq.js';

/** A chat request: the instructions, the input, and a cap on the reply. */
export interface Prompt {
  system: string;
  user: string;
  /** Includes the model's hidden reasoning, not just the visible reply. */
  maxTokens: number;
}

/**
 * A JSON Schema in Groq's strict subset: every property listed as required
 * and additionalProperties false on every object.
 */
export type JsonSchema = Record<string, unknown>;

/** The shape json() replies in, and the name its errors use for it. */
export interface JsonFormat {
  name: string;
  schema: JsonSchema;
}

/** The model was cut off or replied with nothing usable. */
export class UnfinishedOutputError extends Error {}

interface ChatCompletion {
  choices: { message: { content: string | null }; finish_reason: string }[];
}

interface GroqError {
  error?: { code?: string };
}

const CHAT_URL = groqUrl('chat/completions');
// Free on Groq, and supports strict JSON-schema output.
const MODEL = 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 60_000;
// Groq's free tier allows few tokens a minute, so a burst of requests (a
// Triage of 10 emails) is expected to hit 429 and wait its turn.
const MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_AFTER_S = 10;
// A longer wait means the daily limit is spent: fail rather than block
// every other request behind this one.
const MAX_RETRY_AFTER_S = 60;
// Backoff before retrying a server error or network failure: 2s, 4s, 8s...
const BACKOFF_BASE_S = 2;

/** Has a language model, hosted free by Groq, write text or JSON. */
@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  // Requests run one at a time: they share one per-minute token budget.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** Returns the model's trimmed reply. `what` names it in errors. */
  text(prompt: Prompt, what: string): Promise<string> {
    return this.enqueue(() => this.complete(prompt, what));
  }

  /** Returns the model's reply as an object matching `format`'s schema. */
  json<T>(prompt: Prompt, { name, schema }: JsonFormat): Promise<T> {
    return this.enqueue(async () => {
      const reply = await this.complete(prompt, name, {
        type: 'json_schema',
        json_schema: { name, strict: true, schema },
      });
      try {
        return JSON.parse(reply) as T;
      } catch {
        throw new UnfinishedOutputError(`Model returned no valid ${name}`);
      }
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async complete(
    { system, user, maxTokens }: Prompt,
    what: string,
    responseFormat?: object,
  ): Promise<string> {
    const body = JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_completion_tokens: maxTokens,
      // Short rewrites and classifications: little reasoning needed.
      reasoning_effort: 'low',
      include_reasoning: false,
      response_format: responseFormat,
    });
    for (let attempt = 1; ; attempt++) {
      const lastAttempt = attempt === MAX_ATTEMPTS;
      let res: Response;
      try {
        res = await fetch(CHAT_URL, {
          method: 'POST',
          headers: {
            ...groqAuth(this.config),
            'Content-Type': 'application/json',
          },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        // A timeout already waited a minute; retrying would hold the queue.
        if (lastAttempt || !(err instanceof TypeError)) throw err;
        await this.retryIn(backoffS(attempt), `network error: ${err.message}`);
        continue;
      }
      if (res.status === 429) {
        const waitS =
          Number(res.headers.get('retry-after')) || DEFAULT_RETRY_AFTER_S;
        if (!lastAttempt && waitS <= MAX_RETRY_AFTER_S) {
          await this.retryIn(waitS, 'rate limit hit');
          continue;
        }
      } else if (res.status >= 500 && !lastAttempt) {
        await this.retryIn(backoffS(attempt), `server error ${res.status}`);
        continue;
      }
      if (res.status === 400) {
        const { error } = (await res.json()) as GroqError;
        // Groq's check that the reply matches the schema failed.
        if (error?.code === 'json_validate_failed') {
          throw new UnfinishedOutputError(`Model returned no valid ${what}`);
        }
      }
      if (!res.ok) throw new HttpError(res.status, CHAT_URL, 'POST');
      const [choice] = ((await res.json()) as ChatCompletion).choices;
      const reply = choice?.message.content?.trim();
      if (choice?.finish_reason !== 'stop' || !reply) {
        throw new UnfinishedOutputError(
          `Model returned no ${what} (finish_reason: ${choice?.finish_reason})`,
        );
      }
      return reply;
    }
  }

  private async retryIn(seconds: number, reason: string): Promise<void> {
    this.logger.warn(`Groq ${reason}; retrying in ${seconds}s`);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

function backoffS(attempt: number): number {
  return BACKOFF_BASE_S ** attempt;
}
