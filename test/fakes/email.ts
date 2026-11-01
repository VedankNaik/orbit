import { claudeMessage } from './claude.js';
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

/** A Claude request body, as the Anthropic SDK sent it. */
export interface ClaudeRequest {
  model: string;
  system: string;
  messages: { role: string; content: string }[];
}

/**
 * Stubs Google OAuth, Gmail with `messages` as the unread inbox (newest
 * first) and `createDraft` answering draft creation, and Claude with
 * `claude`. Call before building the Nest module: the Anthropic client
 * captures fetch when constructed.
 */
export function stubEmailApis({
  messages,
  claude,
  createDraft = () => json({ id: 'draft-1', message: { id: 'sent-1' } }),
}: {
  messages: GmailMessage[];
  claude: (request: ClaudeRequest) => Response;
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
      case 'api.anthropic.com':
        return Promise.resolve(
          claude(JSON.parse(init?.body as string) as ClaudeRequest),
        );
      default:
        throw new Error(`Unexpected request to ${url.host}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export const CATEGORISE_MODEL = 'claude-haiku-5-5';

/** Requests the Anthropic SDK made, as parsed JSON bodies. */
export function claudeRequests(
  fetchMock: ReturnType<typeof stubEmailApis>,
): ClaudeRequest[] {
  return fetchMock.mock.calls
    .filter(([input]) => new URL(input).host === 'api.anthropic.com')
    .map(([, init]) => JSON.parse(init?.body as string) as ClaudeRequest);
}

/** Claude's categorisation reply. */
export function category(value: string): Response {
  return json(claudeMessage(JSON.stringify({ category: value })));
}

/** Claude declining to answer. */
export function refusal(): Response {
  return json({ ...claudeMessage(''), content: [], stop_reason: 'refusal' });
}

/** Claude's draft reply. */
export function draft(text: string): Response {
  return json(claudeMessage(text));
}
