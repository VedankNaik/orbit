import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import { Telegraf, Telegram } from 'telegraf';
import type { Update } from 'telegraf/types';
import { BriefingModule } from './briefing.module.js';

const testEnv = {
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
};

function commandUpdate(chatId: number, text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: chatId, type: 'private', first_name: 'User' },
      from: { id: chatId, is_bot: false, first_name: 'User' },
      text,
      entities: [{ type: 'bot_command', offset: 0, length: text.length }],
    },
  };
}

describe('/briefing command', () => {
  let app: INestApplication;
  let bot: Telegraf;
  let callApi: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({} as never);
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => testEnv],
        }),
        BriefingModule,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    bot = app.get(Telegraf);
    bot.botInfo = {
      id: 1,
      is_bot: true,
      first_name: 'Orbit',
      username: 'orbit_bot',
      can_join_groups: false,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  it('sends the briefing to the configured chat', async () => {
    await bot.handleUpdate(commandUpdate(42, '/briefing'));

    expect(callApi).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({ chat_id: '42', text: 'briefing coming soon' }),
    );
  });

  it('ignores /briefing from any other chat', async () => {
    await bot.handleUpdate(commandUpdate(999, '/briefing'));

    expect(callApi).not.toHaveBeenCalledWith('sendMessage', expect.anything());
  });
});
