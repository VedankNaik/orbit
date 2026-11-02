import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import {
  base64url,
  category,
  llmRequests,
  draft,
  gmailMessage,
  refusal,
  stubEmailApis,
} from '../../test/fakes/email.js';
import { json } from '../../test/fakes/http.js';
import { EmailModule } from './email.module.js';
import { EmailService } from './email.service.js';

const testEnv = {
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
  GROQ_API_KEY: 'groq-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
};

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
    stubEmailApis({
      messages: [
        gmailMessage({
          id: 'm1',
          from: 'Asha <asha@example.com>',
          subject: 'Prod is down',
          body: 'The API is returning 500s. Can you look?',
        }),
      ],
      llm: ({ categorising }) =>
        categorising ? category('urgent') : draft('On it, looking now.'),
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
    const fetchMock = stubEmailApis({
      messages: [],
      llm: () => category('ignore'),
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
    stubEmailApis({
      messages: [
        gmailMessage({ id: 'urgent-1', body: 'Contract needs signing today' }),
        gmailMessage({ id: 'fyi-1', body: 'Notes from Tuesday attached' }),
        gmailMessage({ id: 'ignore-1', body: '50% off everything' }),
      ],
      llm: ({ categorising, prompt }) => {
        if (!categorising) {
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
  });

  it('gives the model the sender, subject and body of each email', async () => {
    const prompts: string[] = [];
    stubEmailApis({
      messages: [
        gmailMessage({
          id: 'm1',
          from: 'Ravi <ravi@example.com>',
          subject: 'Lunch Friday?',
          body: 'Free for lunch on Friday?',
        }),
      ],
      llm: ({ categorising, prompt }) => {
        prompts.push(prompt);
        return categorising ? category('fyi') : draft('Friday works.');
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

  it("gives the model only the start of a long email's body", async () => {
    const prompts: string[] = [];
    stubEmailApis({
      messages: [
        gmailMessage({
          id: 'long',
          body: `Hi there. ${'Lorem ipsum. '.repeat(2_000)}The end.`,
        }),
      ],
      llm: ({ prompt }) => {
        prompts.push(prompt);
        return category('ignore');
      },
    });
    const email = await createEmail();

    await email.triage();

    expect(prompts[0]).toContain('Hi there.');
    expect(prompts[0]).not.toContain('The end.');
    expect(prompts[0].length).toBeLessThan(10_000);
  });

  it('returns empty categories and drafts when nothing is unread', async () => {
    const fetchMock = stubEmailApis({
      messages: [],
      llm: () => category('ignore'),
    });
    const email = await createEmail();

    await expect(email.triage()).resolves.toEqual({
      emails: [],
      categories: {},
      drafts: {},
    });
    expect(llmRequests(fetchMock)).toEqual([]);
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
    stubEmailApis({ messages: [message], llm: () => category('ignore') });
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
    stubEmailApis({ messages: [message], llm: () => category('ignore') });
    const email = await createEmail();

    const { emails } = await email.triage();

    expect(emails[0].body).toBe('Your order has shipped');
  });

  it('files an email the model will not categorise as ignore and carries on', async () => {
    stubEmailApis({
      messages: [
        gmailMessage({ id: 'odd', body: 'Something the model refuses' }),
        gmailMessage({ id: 'm2', body: 'Can you review my PR?' }),
      ],
      llm: ({ categorising, prompt }) => {
        if (!categorising) return draft('Looking now.');
        return prompt.includes('refuses') ? refusal() : category('urgent');
      },
    });
    const email = await createEmail();

    const state = await email.triage();

    expect(state.categories).toEqual({ odd: 'ignore', m2: 'urgent' });
    expect(state.drafts).toEqual({ m2: 'Looking now.' });
  });

  it('leaves out a draft the model will not write and keeps the others', async () => {
    stubEmailApis({
      messages: [
        gmailMessage({ id: 'odd', body: 'Something the model refuses' }),
        gmailMessage({ id: 'm2', body: 'Can you review my PR?' }),
      ],
      llm: ({ categorising, prompt }) => {
        if (categorising) return category('urgent');
        return prompt.includes('refuses') ? refusal() : draft('Looking now.');
      },
    });
    const email = await createEmail();

    const state = await email.triage();

    expect(state.categories).toEqual({ odd: 'urgent', m2: 'urgent' });
    expect(state.drafts).toEqual({ m2: 'Looking now.' });
  });

  it('fails when the model API rejects the request', async () => {
    stubEmailApis({
      messages: [gmailMessage({ id: 'm1' })],
      llm: () => json({ error: { message: 'bad request' } }, 400),
    });
    const email = await createEmail();

    await expect(email.triage()).rejects.toThrow('400');
  });

  it('gives each Gmail request its own 10 second limit', async () => {
    vi.useFakeTimers();
    const message = gmailMessage({ id: 'm1' });
    stubEmailApis({ messages: [message], llm: () => category('ignore') });
    // Each Google request takes 6s: 18s in all, but none over the limit.
    const fetchMock = vi.mocked(fetch);
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      if (new URL(input as string | URL).host === 'api.groq.com') {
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
