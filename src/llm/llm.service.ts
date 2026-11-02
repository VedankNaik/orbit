import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { HttpError } from '../http/get-json.js';

/** A chat request: the instructions, the input, and a cap on the reply. */
export interface Prompt {
  system: string;
  user: string;
  /** Includes the model's hidden reasoning, not just the visible reply. */
  maxTokens: number;
}

/** The model was cut off or replied with nothing usable. */
export class UnfinishedOutputError extends Error {}

interface ChatCompletion {
  choices: { message: { content: string | null }; finish_reason: string }[];
}

const CHAT_URL = new URL('https://api.groq.com/openai/v1/chat/completions');
// Free on Groq, and supports strict JSON-schema output.
const MODEL = 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 60_000;
// Groq's free tier allows few tokens a minute, so a burst of requests (a
// Triage of 10 emails) is expected to hit 429 and wait its turn.
const MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_AFTER_S = 10;
const MAX_RETRY_AFTER_S = 60;

/** Has a language model, hosted free by Groq, write text or JSON. */
@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  // Requests run one at a time: they share one per-minute token budget.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly config: ConfigService<Env, true>) {}

  /** Returns the model's trimmed reply. `what` names it in errors. */
  async text(prompt: Prompt, what: string): Promise<string> {
    return this.complete(prompt, what);
  }

  /**
   * Returns the model's reply as an object matching `schema`, which must
   * list every property as required and disallow additional properties.
   */
  async json<T>(prompt: Prompt, what: string, schema: object): Promise<T> {
    const reply = await this.complete(prompt, what, {
      type: 'json_schema',
      json_schema: { name: what, strict: true, schema },
    });
    return JSON.parse(reply) as T;
  }

  private complete(
    prompt: Prompt,
    what: string,
    responseFormat?: object,
  ): Promise<string> {
    const run = this.queue.then(() =>
      this.request(prompt, what, responseFormat),
    );
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async request(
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
      const res = await fetch(CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.get('GROQ_API_KEY', { infer: true })}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.status === 429 && attempt < MAX_ATTEMPTS) {
        const waitS = Math.min(
          Number(res.headers.get('retry-after')) || DEFAULT_RETRY_AFTER_S,
          MAX_RETRY_AFTER_S,
        );
        this.logger.warn(`Groq rate limit hit; retrying in ${waitS}s`);
        await new Promise((resolve) => setTimeout(resolve, waitS * 1000));
        continue;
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
}
