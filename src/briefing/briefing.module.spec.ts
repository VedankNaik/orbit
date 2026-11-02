import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Telegraf, Telegram } from 'telegraf';
import { claudeMessage } from '../../test/fakes/claude.js';
import { json } from '../../test/fakes/http.js';
import { commandUpdate, fakeBotInfo } from '../../test/fakes/telegram.js';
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
    'api.anthropic.com': claudeMessage(summary),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) =>
      Promise.resolve(json(responses[new URL(input).host])),
    ),
  );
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
        expect.anything(),
      );
    });
  });

  describe('/briefing command', () => {
    let bot: Telegraf;

    beforeEach(() => {
      bot = app.get(Telegraf);
      fakeBotInfo(bot);
    });

    it('sends the Briefing to the configured chat', async () => {
      await bot.handleUpdate(commandUpdate(42, '/briefing'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({ chat_id: '42', text: summary }),
        expect.anything(),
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
