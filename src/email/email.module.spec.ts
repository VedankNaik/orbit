import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Telegraf, Telegram } from 'telegraf';
import {
  CATEGORISE_MODEL,
  category,
  draft,
  gmailMessage,
  stubEmailApis,
} from '../../test/fakes/email.js';
import { json } from '../../test/fakes/http.js';
import {
  callbackUpdate,
  callsTo as telegramCalls,
  commandUpdate,
  fakeBotInfo,
} from '../../test/fakes/telegram.js';
import { EmailModule } from './email.module.js';

const testEnv = {
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
  ANTHROPIC_API_KEY: 'anthropic-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
};

/** An inbox of one urgent email, which Claude drafts "On it." for. */
function stubOneUrgentEmail(createDraft?: () => Response) {
  return stubEmailApis({
    messages: [
      gmailMessage({
        id: 'm1',
        from: 'Asha <asha@example.com>',
        subject: 'Prod is down',
        body: 'The API is returning 500s.',
      }),
    ],
    claude: ({ model }) =>
      model === CATEGORISE_MODEL ? category('urgent') : draft('On it.'),
    createDraft,
  });
}

/** A raw RFC 2822 message split into its headers and decoded body. */
function parseRaw(raw: string) {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const [head, body] = text.split('\r\n\r\n');
  const headers = Object.fromEntries(
    head.split('\r\n').map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    }),
  );
  return { headers, body: Buffer.from(body, 'base64').toString('utf8') };
}

describe('EmailModule', () => {
  let app: INestApplication;
  let bot: Telegraf;
  let callApi: ReturnType<typeof vi.spyOn>;
  let fetchMock: ReturnType<typeof stubEmailApis>;

  beforeEach(() => {
    let nextMessageId = 100;
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockImplementation((method) =>
        Promise.resolve(
          (method === 'sendMessage'
            ? { message_id: nextMessageId++ }
            : true) as never,
        ),
      );
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  /** Starts the app. Stub fetch first: the Anthropic client captures it. */
  async function start() {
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
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    bot = app.get(Telegraf);
    fakeBotInfo(bot);
  }

  afterEach(async () => {
    await app?.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const callsTo = (method: string) => telegramCalls(callApi, method);

  /** Bodies of the requests that created Gmail drafts. */
  function draftRequests() {
    return fetchMock.mock.calls
      .filter(([input]) => new URL(input).pathname.endsWith('/drafts'))
      .map(([, init]) => JSON.parse(init?.body as string));
  }

  describe('/emails command', () => {
    it('sends each draft with Approve and Discard buttons', async () => {
      fetchMock = stubEmailApis({
        messages: [
          gmailMessage({ id: 'm1', from: 'Asha <asha@example.com>' }),
          gmailMessage({ id: 'm2', from: 'Ravi <ravi@example.com>' }),
          gmailMessage({ id: 'm3', from: 'Deals <deals@shop.example>' }),
        ],
        claude: ({ model, messages }) => {
          const prompt = messages[0].content;
          if (model !== CATEGORISE_MODEL) {
            return draft(prompt.includes('Asha') ? 'Hi Asha' : 'Hi Ravi');
          }
          if (prompt.includes('Asha')) return category('urgent');
          return category(prompt.includes('Ravi') ? 'fyi' : 'ignore');
        },
      });
      await start();

      await bot.handleUpdate(commandUpdate(42, '/emails'));

      const sent = callsTo('sendMessage');
      expect(sent).toHaveLength(2);
      expect(sent[0].text).toBe(
        'Urgent: Asha <asha@example.com>\nSubject m1\n\nHi Asha',
      );
      expect(sent[1].text).toBe(
        'FYI: Ravi <ravi@example.com>\nSubject m2\n\nHi Ravi',
      );
      for (const message of sent) {
        expect(message.reply_markup).toEqual({
          inline_keyboard: [
            [
              { text: 'Approve', callback_data: 'email:approve' },
              { text: 'Discard', callback_data: 'email:discard' },
            ],
          ],
        });
      }
    });

    it('says so when no email needs a reply', async () => {
      fetchMock = stubEmailApis({
        messages: [gmailMessage({ id: 'm1' })],
        claude: () => category('ignore'),
      });
      await start();

      await bot.handleUpdate(commandUpdate(42, '/emails'));

      expect(callsTo('sendMessage')).toEqual([
        expect.objectContaining({ text: 'No unread emails need a reply.' }),
      ]);
    });

    it('replaces drafts still pending from an earlier run', async () => {
      fetchMock = stubOneUrgentEmail();
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'That draft is no longer pending.',
      });

      await bot.handleUpdate(callbackUpdate(42, 101, 'email:approve'));
      expect(draftRequests()).toHaveLength(1);
    });

    it('apologises when Triage fails', async () => {
      fetchMock = stubEmailApis({
        messages: [gmailMessage({ id: 'm1' })],
        claude: () =>
          json(
            {
              type: 'error',
              error: { type: 'invalid_request_error', message: 'bad' },
            },
            400,
          ),
      });
      await start();

      await bot.handleUpdate(commandUpdate(42, '/emails'));

      expect(callsTo('sendMessage')).toEqual([
        expect.objectContaining({
          text: "Sorry, I couldn't check your email. Try again later.",
        }),
      ]);
    });
  });

  describe('Approve', () => {
    it('saves the reply to Gmail Drafts in the email thread', async () => {
      fetchMock = stubOneUrgentEmail();
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));

      const [request] = draftRequests();
      expect(request.message.threadId).toBe('thread-m1');
      const { headers, body } = parseRaw(request.message.raw);
      expect(headers).toMatchObject({
        To: 'Asha <asha@example.com>',
        Subject: 'Re: Prod is down',
        'In-Reply-To': '<m1@mail.example.com>',
        References: '<m1@mail.example.com>',
      });
      expect(body).toBe('On it.');
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'Saved to Gmail Drafts.',
        reply_parameters: { message_id: 100 },
      });
    });

    it("keeps a sender's line breaks from adding headers to the reply", async () => {
      fetchMock = stubEmailApis({
        messages: [
          gmailMessage({
            id: 'm1',
            subject: 'Hello\r\nBcc: attacker@example.com',
          }),
        ],
        claude: ({ model }) =>
          model === CATEGORISE_MODEL ? category('urgent') : draft('Hi.'),
      });
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));

      const { headers } = parseRaw(draftRequests()[0].message.raw);
      expect(headers).not.toHaveProperty('Bcc');
      expect(headers.Subject).toBe('Re: Hello Bcc: attacker@example.com');
    });

    it('never sends the email', async () => {
      fetchMock = stubOneUrgentEmail();
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));

      const gmailPaths = fetchMock.mock.calls
        .map(([input]) => new URL(input))
        .filter((url) => url.host === 'gmail.googleapis.com')
        .map((url) => url.pathname);
      expect(gmailPaths.some((path) => path.includes('send'))).toBe(false);
    });

    it('saves a draft only once when tapped twice', async () => {
      fetchMock = stubOneUrgentEmail();
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));
      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));

      expect(draftRequests()).toHaveLength(1);
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'That draft is no longer pending.',
      });
    });

    it('keeps the draft pending when Gmail fails, so it can be retried', async () => {
      let failures = 1;
      fetchMock = stubOneUrgentEmail(() =>
        failures-- > 0
          ? json({ error: 'unavailable' }, 503)
          : json({ id: 'draft-1' }),
      );
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'Something went wrong. Try again.',
      });

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));
      expect(draftRequests()).toHaveLength(2);
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'Saved to Gmail Drafts.',
      });
    });
  });

  describe('Discard', () => {
    it('drops the draft without saving it', async () => {
      fetchMock = stubOneUrgentEmail();
      await start();
      await bot.handleUpdate(commandUpdate(42, '/emails'));

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:discard'));
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'Discarded.',
        reply_parameters: { message_id: 100 },
      });

      await bot.handleUpdate(callbackUpdate(42, 100, 'email:approve'));
      expect(draftRequests()).toEqual([]);
      expect(callsTo('sendMessage').at(-1)).toMatchObject({
        text: 'That draft is no longer pending.',
      });
    });
  });
});
