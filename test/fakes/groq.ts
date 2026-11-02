import { json } from './http.js';

/** A Groq chat completions request body, as LlmService sends it. */
export interface ChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  response_format?: { type: string; json_schema: { name: string } };
}

/** A Groq chat completion reply body whose content is `text`. */
export function chatCompletion(text: string, finishReason = 'stop') {
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    model: 'openai/gpt-oss-120b',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: finishReason,
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  };
}

/** `chatCompletion` as a stubbed fetch returns it. */
export function chatReply(text: string, finishReason = 'stop'): Response {
  return json(chatCompletion(text, finishReason));
}

/** Groq turning a request away for exceeding a rate limit. */
export function rateLimited(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({ error: { message: 'Rate limit reached' } }),
    { status: 429, headers: { 'retry-after': String(retryAfterSeconds) } },
  );
}

/** The user turn of `request`: what the model was asked about. */
export function userPrompt(request: ChatRequest): string {
  return request.messages.findLast((m) => m.role === 'user')?.content ?? '';
}

/** Bodies of the requests sent to Groq's chat completions endpoint. */
export function chatRequests(fetchMock: {
  mock: { calls: unknown[][] };
}): ChatRequest[] {
  return (fetchMock.mock.calls as [string | URL, RequestInit | undefined][])
    .filter(([input]) => new URL(input).pathname.endsWith('/chat/completions'))
    .map(([, init]) => JSON.parse(init?.body as string) as ChatRequest);
}
