import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { claudeMessage } from '../../test/fakes/claude.js';
import { json } from '../../test/fakes/http.js';
import { EmailModule } from './email.module.js';
import { EmailService } from './email.service.js';

const testEnv = {
  ANTHROPIC_API_KEY: 'anthropic-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
};

interface MessagePart {
  mimeType: string;
  headers?: { name: string; value: string }[];
  body?: { size: number; data?: string };
  parts?: MessagePart[];
}

interface GmailMessage {
  id: string;
  threadId: string;
  snippet: string;
  payload: MessagePart;
}

function base64url(text: string): string {
  return Buffer.from(text).toString('base64url');
}

/** A Gmail API message in format=full with a single text/plain body. */
function gmailMessage({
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
interface ClaudeRequest {
  model: string;
  system: string;
  messages: { role: string; content: string }[];
}

/**
 * Stubs Google OAuth, Gmail with `messages` as the unread inbox (newest
 * first), and Claude with `claude`. Call before createEmail(): the Anthropic
 * client captures fetch when constructed.
 */
function stubApis({
  messages,
  claude,
}: {
  messages: GmailMessage[];
  claude: (request: ClaudeRequest) => Response;
}) {
  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    switch (url.host) {
      case 'oauth2.googleapis.com':
        return Promise.resolve(json({ access_token: 'access-token' }));
      case 'gmail.googleapis.com': {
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

const CATEGORISE_MODEL = 'claude-haiku-5-5';

/** Requests the Anthropic SDK made, as parsed JSON bodies. */
function claudeRequests(
  fetchMock: ReturnType<typeof stubApis>,
): ClaudeRequest[] {
  return fetchMock.mock.calls
    .filter(([input]) => new URL(input).host === 'api.anthropic.com')
    .map(([, init]) => JSON.parse(init?.body as string) as ClaudeRequest);
}

/** Claude's categorisation reply. */
function category(value: string): Response {
  return json(claudeMessage(JSON.stringify({ category: value })));
}

/** Claude declining to answer. */
function refusal(): Response {
  return json({ ...claudeMessage(''), content: [], stop_reason: 'refusal' });
}

/** Claude's draft reply. */
function draft(text: string): Response {
  return json(claudeMessage(text));
}

async function createEmail(): Promise<EmailService> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => testEnv],
      }),
      EmailModule,
    ],
  }).compile();
  return moduleRef.get(EmailService);
}

describe('EmailService.triage()', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('categorises an unread email and drafts a reply to it', async () => {
    stubApis({
      messages: [
        gmailMessage({
          id: 'm1',
          from: 'Asha <asha@example.com>',
          subject: 'Prod is down',
          body: 'The API is returning 500s. Can you look?',
        }),
      ],
      claude: ({ model }) =>
        model === CATEGORISE_MODEL
          ? category('urgent')
          : draft('On it, looking now.'),
    });
    const email = await createEmail();

    await expect(email.triage()).resolves.toEqual({
      emails: [
        {
          id: 'm1',
          threadId: 'thread-m1',
          messageId: '<m1@mail.example.com>',
          from: 'Asha <asha@example.com>',
          subject: 'Prod is down',
          body: 'The API is returning 500s. Can you look?',
        },
      ],
      categories: { m1: 'urgent' },
      drafts: { m1: 'On it, looking now.' },
    });
  });

  it('reads the 10 most recent unread inbox emails with an OAuth token', async () => {
    const fetchMock = stubApis({
      messages: [],
      claude: () => category('ignore'),
    });
    const email = await createEmail();

    await email.triage();

    const [tokenInput, tokenInit] = fetchMock.mock.calls[0];
    expect(new URL(tokenInput).pathname).toBe('/token');
    expect(Object.fromEntries(tokenInit?.body as URLSearchParams)).toEqual({
      client_id: 'client-id',
      client_secret: 'client-secret',
      refresh_token: 'refresh-token',
      grant_type: 'refresh_token',
    });

    const [listInput, listInit] = fetchMock.mock.calls[1];
    const url = new URL(listInput);
    expect(url.pathname).toBe('/gmail/v1/users/me/messages');
    expect(url.searchParams.get('q')).toBe('is:unread in:inbox');
    expect(url.searchParams.get('maxResults')).toBe('10');
    expect(new Headers(listInit?.headers).get('Authorization')).toBe(
      'Bearer access-token',
    );
  });

  it('drafts replies to urgent and FYI emails but not ignored ones', async () => {
    const fetchMock = stubApis({
      messages: [
        gmailMessage({ id: 'urgent-1', body: 'Contract needs signing today' }),
        gmailMessage({ id: 'fyi-1', body: 'Notes from Tuesday attached' }),
        gmailMessage({ id: 'ignore-1', body: '50% off everything' }),
      ],
      claude: ({ model, messages }) => {
        const prompt = messages[0].content;
        if (model !== CATEGORISE_MODEL) {
          return draft(`Reply to ${prompt.match(/Subject ([\w-]+)/)![1]}`);
        }
        if (prompt.includes('signing')) return category('urgent');
        if (prompt.includes('Notes')) return category('fyi');
        return category('ignore');
      },
    });
    const email = await createEmail();

    const state = await email.triage();

    expect(state.categories).toEqual({
      'urgent-1': 'urgent',
      'fyi-1': 'fyi',
      'ignore-1': 'ignore',
    });
    expect(state.drafts).toEqual({
      'urgent-1': 'Reply to urgent-1',
      'fyi-1': 'Reply to fyi-1',
    });
    const draftRequests = claudeRequests(fetchMock).filter(
      ({ model }) => model !== CATEGORISE_MODEL,
    );
    expect(draftRequests.map((r) => r.model)).toEqual([
      'claude-opus-5-5',
      'claude-opus-5-5',
    ]);
  });

  it('gives Claude the sender, subject and body of each email', async () => {
    const prompts: string[] = [];
    stubApis({
      messages: [
        gmailMessage({
          id: 'm1',
          from: 'Ravi <ravi@example.com>',
          subject: 'Lunch Friday?',
          body: 'Free for lunch on Friday?',
        }),
      ],
      claude: ({ model, messages }) => {
        prompts.push(messages[0].content);
        return model === CATEGORISE_MODEL
          ? category('fyi')
          : draft('Friday works.');
      },
    });
    const email = await createEmail();

    await email.triage();

    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain('Ravi <ravi@example.com>');
      expect(prompt).toContain('Lunch Friday?');
      expect(prompt).toContain('Free for lunch on Friday?');
    }
  });

  it('returns empty categories and drafts when nothing is unread', async () => {
    const fetchMock = stubApis({
      messages: [],
      claude: () => category('ignore'),
    });
    const email = await createEmail();

    await expect(email.triage()).resolves.toEqual({
      emails: [],
      categories: {},
      drafts: {},
    });
    expect(claudeRequests(fetchMock)).toEqual([]);
  });

  it('reads the plain-text part of a multipart email', async () => {
    const message = gmailMessage({ id: 'm1' });
    message.payload = {
      mimeType: 'multipart/mixed',
      headers: message.payload.headers,
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            {
              mimeType: 'text/plain',
              body: { size: 11, data: base64url('Plain héllo') },
            },
            {
              mimeType: 'text/html',
              body: { size: 18, data: base64url('<p>Plain héllo</p>') },
            },
          ],
        },
        {
          mimeType: 'application/pdf',
          body: { size: 0 },
        },
      ],
    };
    stubApis({ messages: [message], claude: () => category('ignore') });
    const email = await createEmail();

    const { emails } = await email.triage();

    expect(emails[0].body).toBe('Plain héllo');
  });

  it("falls back to Gmail's snippet when an email has no plain text", async () => {
    const message = gmailMessage({ id: 'm1' });
    message.snippet = 'Your order has shipped';
    message.payload = {
      mimeType: 'text/html',
      headers: message.payload.headers,
      body: { size: 30, data: base64url('<p>Your order has shipped</p>') },
    };
    stubApis({ messages: [message], claude: () => category('ignore') });
    const email = await createEmail();

    const { emails } = await email.triage();

    expect(emails[0].body).toBe('Your order has shipped');
  });

  it('files an email Claude will not categorise as ignore and carries on', async () => {
    stubApis({
      messages: [
        gmailMessage({ id: 'odd', body: 'Something Claude refuses' }),
        gmailMessage({ id: 'm2', body: 'Can you review my PR?' }),
      ],
      claude: ({ model, messages }) => {
        if (model !== CATEGORISE_MODEL) return draft('Looking now.');
        return messages[0].content.includes('refuses')
          ? refusal()
          : category('urgent');
      },
    });
    const email = await createEmail();

    const state = await email.triage();

    expect(state.categories).toEqual({ odd: 'ignore', m2: 'urgent' });
    expect(state.drafts).toEqual({ m2: 'Looking now.' });
  });

  it('leaves out a draft Claude will not write and keeps the others', async () => {
    stubApis({
      messages: [
        gmailMessage({ id: 'odd', body: 'Something Claude refuses' }),
        gmailMessage({ id: 'm2', body: 'Can you review my PR?' }),
      ],
      claude: ({ model, messages }) => {
        if (model === CATEGORISE_MODEL) return category('urgent');
        return messages[0].content.includes('refuses')
          ? refusal()
          : draft('Looking now.');
      },
    });
    const email = await createEmail();

    const state = await email.triage();

    expect(state.categories).toEqual({ odd: 'urgent', m2: 'urgent' });
    expect(state.drafts).toEqual({ m2: 'Looking now.' });
  });

  it('fails when the Claude API rejects the request', async () => {
    stubApis({
      messages: [gmailMessage({ id: 'm1' })],
      claude: () =>
        json(
          {
            type: 'error',
            error: { type: 'invalid_request_error', message: 'bad request' },
          },
          400,
        ),
    });
    const email = await createEmail();

    await expect(email.triage()).rejects.toThrow('bad request');
  });

  it('gives each Gmail request its own 10 second limit', async () => {
    vi.useFakeTimers();
    const message = gmailMessage({ id: 'm1' });
    stubApis({ messages: [message], claude: () => category('ignore') });
    // Each Google request takes 6s: 18s in all, but none over the limit.
    const fetchMock = vi.mocked(fetch);
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      if (new URL(input as string | URL).host === 'api.anthropic.com') {
        return respond(input, init);
      }
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal!.reason),
        );
        setTimeout(() => resolve(respond(input, init)), 6_000);
      });
    });
    const email = await createEmail();

    const result = email.triage();
    await vi.advanceTimersByTimeAsync(18_000);

    await expect(result).resolves.toMatchObject({
      categories: { m1: 'ignore' },
    });
  });
});
