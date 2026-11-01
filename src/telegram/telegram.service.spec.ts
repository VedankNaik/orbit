import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Telegraf, Telegram } from 'telegraf';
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
    vi.restoreAllMocks();
  });

  it('send() delivers the text to the configured chat', async () => {
    const moduleRef = await createModule();

    await moduleRef.get(TelegramService).send('hello');

    expect(callApi).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({ chat_id: '42', text: 'hello' }),
    );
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
    bot.botInfo = {
      id: 1,
      is_bot: true,
      first_name: 'Orbit',
      username: 'orbit_bot',
      can_join_groups: false,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };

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
