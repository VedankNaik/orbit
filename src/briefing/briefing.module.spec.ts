import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Telegraf, Telegram } from 'telegraf';
import type { Update } from 'telegraf/types';
import { BriefingModule } from './briefing.module.js';

const testEnv = {
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
  ANTHROPIC_API_KEY: 'anthropic-key',
  TZ: 'Asia/Kolkata',
  OPENWEATHER_API_KEY: 'weather-key',
  WEATHER_CITY: 'Pune',
  NEWSAPI_KEY: 'news-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
};

const summary = 'Weather\nSunny.\n\nNews\nQuiet day.\n\nCalendar\nFree.';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Stubs global fetch so every Briefing source and Claude answer. */
function stubApis() {
  const responses: Record<string, unknown> = {
    'api.openweathermap.org': {
      name: 'Pune',
      weather: [{ description: 'clear sky' }],
      main: { temp: 28, feels_like: 30, humidity: 40 },
    },
    'newsapi.org': { articles: [] },
    'oauth2.googleapis.com': { access_token: 'access-token' },
    'www.googleapis.com': { items: [] },
    'api.anthropic.com': {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: [{ type: 'text', text: summary }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 50 },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) =>
      Promise.resolve(json(responses[new URL(input).host])),
    ),
  );
}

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

describe('BriefingModule', () => {
  let app: INestApplication;
  let callApi: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({} as never);
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
    // The Anthropic client captures fetch when constructed, so stub first.
    stubApis();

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
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('GET /briefing/run', () => {
    it('sends the Briefing and returns it', async () => {
      await request(app.getHttpServer())
        .get('/briefing/run')
        .expect(200)
        .expect({ message: summary });

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({ chat_id: '42', text: summary }),
      );
    });
  });

  describe('/briefing command', () => {
    let bot: Telegraf;

    beforeEach(() => {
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

    it('sends the Briefing to the configured chat', async () => {
      await bot.handleUpdate(commandUpdate(42, '/briefing'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({ chat_id: '42', text: summary }),
      );
    });

    it('ignores /briefing from any other chat', async () => {
      await bot.handleUpdate(commandUpdate(999, '/briefing'));

      expect(callApi).not.toHaveBeenCalledWith(
        'sendMessage',
        expect.anything(),
      );
    });
  });
});
