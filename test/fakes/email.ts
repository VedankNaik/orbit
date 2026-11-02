import { chatReply, userPrompt, type ChatRequest } from './groq.js';
import { json } from './http.js';

export interface MessagePart {
  mimeType: string;
  headers?: { name: string; value: string }[];
  body?: { size: number; data?: string };
  parts?: MessagePart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  snippet: string;
  payload: MessagePart;
}

export function base64url(text: string): string {
  return Buffer.from(text).toString('base64url');
}

/** A Gmail API message in format=full with a single text/plain body. */
export function gmailMessage({
  id,
  from = 'Asha <asha@example.com>',
  subject = `Subject ${id}`,
  body = `Body ${id}`,
}: {
  id: string;
  from?: string;
  subject?: string;
  body?: string;
}): GmailMessage {
  return {
    id,
    threadId: `thread-${id}`,
    snippet: body.slice(0, 100),
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: from },
        { name: 'Subject', value: subject },
        { name: 'Message-ID', value: `<${id}@mail.example.com>` },
      ],
      body: { size: body.length, data: base64url(body) },
    },
  };
}

/** A request to the model, as Triage tests tell them apart. */
export interface LlmRequest {
  /** True when sorting an email, false when drafting a reply to it. */
  categorising: boolean;
  /** The email, as the model was given it. */
  prompt: string;
}

/**
 * Stubs Google OAuth, Gmail with `messages` as the unread inbox (newest
 * first) and `createDraft` answering draft creation, and the model with
 * `llm`.
 */
export function stubEmailApis({
  messages,
  llm,
  createDraft = () => json({ id: 'draft-1', message: { id: 'sent-1' } }),
}: {
  messages: GmailMessage[];
  llm: (request: LlmRequest) => Response;
  createDraft?: () => Response;
}) {
  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    switch (url.host) {
      case 'oauth2.googleapis.com':
        return Promise.resolve(json({ access_token: 'access-token' }));
      case 'gmail.googleapis.com': {
        if (url.pathname.endsWith('/drafts')) {
          return Promise.resolve(createDraft());
        }
        const id = url.pathname.match(/\/messages\/([^/]+)$/)?.[1];
        if (!id) {
          return Promise.resolve(
            json({
              messages: messages.map((m) => ({
                id: m.id,
                threadId: m.threadId,
              })),
              resultSizeEstimate: messages.length,
            }),
          );
        }
        const message = messages.find((m) => m.id === id);
        return Promise.resolve(
          message ? json(message) : json({ error: 'not found' }, 404),
        );
      }
      case 'api.groq.com':
        return Promise.resolve(llm(llmRequest(init)));
      default:
        throw new Error(`Unexpected request to ${url.host}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function llmRequest(init?: RequestInit): LlmRequest {
  const request = JSON.parse(init?.body as string) as ChatRequest;
  return {
    categorising: request.response_format !== undefined,
    prompt: userPrompt(request),
  };
}

/** Requests made to the model, as Triage tests tell them apart. */
export function llmRequests(
  fetchMock: ReturnType<typeof stubEmailApis>,
): LlmRequest[] {
  return fetchMock.mock.calls
    .filter(([input]) => new URL(input).host === 'api.groq.com')
    .map(([, init]) => llmRequest(init));
}

/** The model's categorisation reply. */
export function category(value: string): Response {
  return chatReply(JSON.stringify({ category: value }));
}

/** The model declining to answer. */
export function refusal(): Response {
  return chatReply('', 'content_filter');
}

/** The model's draft reply. */
export function draft(text: string): Response {
  return chatReply(text);
}
