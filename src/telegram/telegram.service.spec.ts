import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Telegraf, Telegram } from 'telegraf';
import {
  callbackUpdate,
  callsTo as telegramCalls,
  fakeBotInfo,
} from '../../test/fakes/telegram.js';
import { TelegramModule } from './telegram.module.js';
import { TelegramService } from './telegram.service.js';

const testEnv = {
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
};

async function createModule() {
  return Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => testEnv],
      }),
      TelegramModule,
    ],
  }).compile();
}

describe('TelegramService', () => {
  let callApi: ReturnType<typeof vi.spyOn>;
  let launch: ReturnType<typeof vi.spyOn>;
  let stop: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({} as never);
    launch = vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    stop = vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Texts of the messages sent, in order. */
  function sentTexts(): string[] {
    return (callApi.mock.calls as [string, { text: string }][])
      .filter(([method]) => method === 'sendMessage')
      .map(([, payload]) => payload.text);
  }

  it('send() delivers the text to the configured chat', async () => {
    const moduleRef = await createModule();

    await moduleRef.get(TelegramService).send('hello');

    expect(callApi).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({ chat_id: '42', text: 'hello' }),
      expect.anything(),
    );
  });

  it("send() splits text over Telegram's 4096-character limit at line breaks", async () => {
    const moduleRef = await createModule();
    const [a, b] = ['a', 'b'].map((ch) => ch.repeat(3000));

    await moduleRef.get(TelegramService).send(`${a}\n${b}`);

    expect(sentTexts()).toEqual([a, b]);
  });

  it('send() hard-splits a single line over the limit', async () => {
    const moduleRef = await createModule();

    await moduleRef.get(TelegramService).send('x'.repeat(5000));

    expect(sentTexts()).toEqual(['x'.repeat(4096), 'x'.repeat(904)]);
  });

  it('send() gives up on a message Telegram never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Settles only when aborted, as a real hung request would.
    callApi.mockImplementation(
      (
        _method: string,
        _payload: unknown,
        { signal }: { signal: AbortSignal },
      ) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        ),
    );
    const moduleRef = await createModule();

    const sent = moduleRef.get(TelegramService).send('hello');
    const failed = expect(sent).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(10_000);

    await failed;
  });

  it('sendWithButtons() sends a row of inline buttons and returns the message id', async () => {
    callApi.mockResolvedValue({ message_id: 7 } as never);
    const moduleRef = await createModule();

    await expect(
      moduleRef.get(TelegramService).sendWithButtons('Draft reply', [
        { label: 'Approve', action: 'approve' },
        { label: 'Discard', action: 'discard' },
      ]),
    ).resolves.toBe(7);

    expect(callApi).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({
        chat_id: '42',
        text: 'Draft reply',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Approve', callback_data: 'approve' },
              { text: 'Discard', callback_data: 'discard' },
            ],
          ],
        },
      }),
    );
  });

  describe('button()', () => {
    async function createBot(handler: (messageId: number) => Promise<string>) {
      const app = (await createModule()).createNestApplication({
        logger: false,
      });
      app.get(TelegramService).button('approve', handler);
      await app.init();
      const bot = app.get(Telegraf);
      fakeBotInfo(bot);
      return { app, bot };
    }

    const callsTo = (method: string) => telegramCalls(callApi, method);

    it('acknowledges the tap before running the handler', async () => {
      let acknowledged = 0;
      const { app, bot } = await createBot(() => {
        acknowledged = callsTo('answerCallbackQuery').length;
        return Promise.resolve('Saved.');
      });

      await bot.handleUpdate(callbackUpdate(42, 7, 'approve'));

      expect(acknowledged).toBe(1);
      await app.close();
    });

    it('passes the tapped message id and replies to it with the result', async () => {
      const handler = vi.fn(() => Promise.resolve('Saved.'));
      const { app, bot } = await createBot(handler);

      await bot.handleUpdate(callbackUpdate(42, 7, 'approve'));

      expect(handler).toHaveBeenCalledWith(7);
      expect(callsTo('sendMessage')).toEqual([
        expect.objectContaining({
          chat_id: '42',
          text: 'Saved.',
          reply_parameters: { message_id: 7 },
        }),
      ]);
      expect(callsTo('editMessageReplyMarkup')).toEqual([
        expect.objectContaining({ message_id: 7 }),
      ]);
      expect(callsTo('answerCallbackQuery')).toHaveLength(1);
      await app.close();
    });

    it('ignores taps from any other chat', async () => {
      const handler = vi.fn(() => Promise.resolve('Saved.'));
      const { app, bot } = await createBot(handler);

      await bot.handleUpdate(callbackUpdate(999, 7, 'approve'));

      expect(handler).not.toHaveBeenCalled();
      expect(callsTo('sendMessage')).toEqual([]);
      await app.close();
    });

    it('keeps the buttons and tells the user when the handler fails', async () => {
      const { app, bot } = await createBot(() =>
        Promise.reject(new Error('boom')),
      );

      await expect(
        bot.handleUpdate(callbackUpdate(42, 7, 'approve')),
      ).resolves.toBeUndefined();

      expect(callsTo('editMessageReplyMarkup')).toEqual([]);
      expect(callsTo('sendMessage')).toEqual([
        expect.objectContaining({
          text: 'Something went wrong. Try again.',
          reply_parameters: { message_id: 7 },
        }),
      ]);
      await app.close();
    });

    it('still replies when removing the buttons fails', async () => {
      callApi.mockImplementation((method: string) =>
        method === 'editMessageReplyMarkup'
          ? Promise.reject(new Error('message is not modified'))
          : Promise.resolve({} as never),
      );
      const { app, bot } = await createBot(() => Promise.resolve('Saved.'));

      await bot.handleUpdate(callbackUpdate(42, 7, 'approve'));

      expect(callsTo('sendMessage')).toEqual([
        expect.objectContaining({ text: 'Saved.' }),
      ]);
      await app.close();
    });
  });

  it('launches the bot on bootstrap and stops it on shutdown', async () => {
    const app = (await createModule()).createNestApplication();

    await app.init();
    expect(launch).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();

    await app.close();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('waits for in-flight updates to drain before shutdown completes', async () => {
    let finishPolling!: () => void;
    launch.mockReturnValue(
      new Promise<void>((resolve) => (finishPolling = resolve)),
    );
    const app = (await createModule()).createNestApplication();
    await app.init();

    let closed = false;
    const closing = app.close().then(() => (closed = true));
    await vi.waitFor(() => expect(stop).toHaveBeenCalled());
    expect(closed).toBe(false);

    finishPolling();
    await closing;
    expect(closed).toBe(true);
  });

  it('logs a failing command instead of rethrowing out of the update loop', async () => {
    const app = (await createModule()).createNestApplication({ logger: false });
    const telegram = app.get(TelegramService);
    telegram.command('boom', () => Promise.reject(new Error('boom')));
    await app.init();

    const bot = app.get(Telegraf);
    fakeBotInfo(bot);

    await expect(
      bot.handleUpdate({
        update_id: 1,
        message: {
          message_id: 1,
          date: 0,
          chat: { id: 42, type: 'private', first_name: 'User' },
          from: { id: 42, is_bot: false, first_name: 'User' },
          text: '/boom',
          entities: [{ type: 'bot_command', offset: 0, length: 5 }],
        },
      }),
    ).resolves.toBeUndefined();

    await app.close();
  });
});
