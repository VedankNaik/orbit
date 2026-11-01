import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Telegram } from 'telegraf';
import { BriefingModule } from './briefing.module.js';
import { BriefingService } from './briefing.service.js';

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

const weatherResponse = {
  name: 'Pune',
  weather: [{ description: 'clear sky' }],
  main: { temp: 28.4, feels_like: 30.1, humidity: 40 },
};

function newsResponse(count: number) {
  return {
    status: 'ok',
    totalResults: count,
    articles: Array.from({ length: count }, (_, i) => ({
      source: { id: null, name: `Source ${i + 1}` },
      title: `Headline ${i + 1}`,
      url: `https://example.com/${i + 1}`,
    })),
  };
}

type Route = (url: URL, init?: RequestInit) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const failures: [string, Route][] = [
  ['responds with an error status', () => json({ message: 'nope' }, 500)],
  [
    'is unreachable',
    () => {
      throw new TypeError('fetch failed');
    },
  ],
];

/** Stubs global fetch, dispatching each request by host to a route. */
function stubFetch(routes: Record<string, Route>) {
  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const route = routes[url.host];
    if (!route) throw new Error(`Unexpected request to ${url.host}`);
    return Promise.resolve(route(url, init));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function createBriefing(): Promise<BriefingService> {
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
  return moduleRef.get(BriefingService);
}

function claudeMessage(text: string) {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}

const summary = [
  'Weather\nSunny in Pune, 28°C.',
  'News\n1. Headline 1',
  'Calendar\nNo events today.',
].join('\n\n');

describe('BriefingService.run()', () => {
  let callApi: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({} as never);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * Stubs every API run() calls, with Claude returning the summary; `overrides`
   * replaces individual hosts. Call before createBriefing(): the Anthropic
   * client captures fetch when constructed.
   */
  function stubApis(overrides: Record<string, Route> = {}) {
    return stubFetch({
      'api.openweathermap.org': () => json(weatherResponse),
      'newsapi.org': () => json(newsResponse(1)),
      'oauth2.googleapis.com': () => json({ access_token: 'access-token' }),
      'www.googleapis.com': () => json({ items: [] }),
      'api.anthropic.com': () => json(claudeMessage(summary)),
      ...overrides,
    });
  }

  /** Requests the Anthropic SDK made, as parsed JSON bodies. */
  function claudeRequests(fetchMock: ReturnType<typeof stubFetch>) {
    return fetchMock.mock.calls
      .filter(([input]) => new URL(input).host === 'api.anthropic.com')
      .map(([, init]) => JSON.parse(init?.body as string));
  }

  it('summarises the day with Claude Haiku and sends it to Telegram', async () => {
    const fetchMock = stubApis();
    const briefing = await createBriefing();

    await expect(briefing.run()).resolves.toBe(summary);

    expect(callApi).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({ chat_id: '42', text: summary }),
    );
    const [request] = claudeRequests(fetchMock);
    expect(request.model).toBe('claude-haiku-5-5');
    const prompt = JSON.stringify(request.messages);
    expect(prompt).toContain(
      'Pune: 28°C, clear sky (feels like 30°C, humidity 40%)',
    );
    expect(prompt).toContain('1. Headline 1 (Source 1)');
    expect(prompt).toContain('No events today');
  });

  it('tells Claude which source failed and still delivers', async () => {
    const fetchMock = stubApis({
      'newsapi.org': () => json({ message: 'rate limited' }, 429),
    });
    const briefing = await createBriefing();

    await expect(briefing.run()).resolves.toBe(summary);

    const prompt = JSON.stringify(claudeRequests(fetchMock)[0].messages);
    expect(prompt).toContain('News unavailable');
    expect(prompt).toContain(
      'Pune: 28°C, clear sky (feels like 30°C, humidity 40%)',
    );
    expect(callApi).toHaveBeenCalledWith(
      'sendMessage',
      expect.objectContaining({ text: summary }),
    );
  });

  it('sends nothing when Claude refuses', async () => {
    stubApis({
      'api.anthropic.com': () =>
        json({ ...claudeMessage(''), content: [], stop_reason: 'refusal' }),
    });
    const briefing = await createBriefing();

    await expect(briefing.run()).rejects.toThrow('refusal');
    expect(callApi).not.toHaveBeenCalled();
  });
});

describe('BriefingService data fetching', () => {
  let briefing: BriefingService;

  beforeEach(async () => {
    briefing = await createBriefing();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('fetchWeather()', () => {
    it('returns current conditions for the configured city', async () => {
      const fetchMock = stubFetch({
        'api.openweathermap.org': () => json(weatherResponse),
      });

      await expect(briefing.fetchWeather()).resolves.toBe(
        'Pune: 28°C, clear sky (feels like 30°C, humidity 40%)',
      );

      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.pathname).toBe('/data/2.5/weather');
      expect(url.searchParams.get('q')).toBe('Pune');
      expect(url.searchParams.get('appid')).toBe('weather-key');
      expect(url.searchParams.get('units')).toBe('metric');
    });

    it.each(failures)(
      'returns "Weather unavailable" when the API %s',
      async (_, route) => {
        stubFetch({ 'api.openweathermap.org': route });

        await expect(briefing.fetchWeather()).resolves.toBe(
          'Weather unavailable',
        );
      },
    );
  });

  describe('fetchNews()', () => {
    it('returns the top 5 AI/tech/software headlines', async () => {
      const fetchMock = stubFetch({
        'newsapi.org': () => json(newsResponse(6)),
      });

      await expect(briefing.fetchNews()).resolves.toBe(
        [
          '1. Headline 1 (Source 1)',
          '2. Headline 2 (Source 2)',
          '3. Headline 3 (Source 3)',
          '4. Headline 4 (Source 4)',
          '5. Headline 5 (Source 5)',
        ].join('\n'),
      );

      const [input, init] = fetchMock.mock.calls[0];
      const url = new URL(input);
      expect(url.pathname).toBe('/v2/everything');
      expect(url.searchParams.get('q')).toBe(
        'AI OR tech OR "software engineering"',
      );
      expect(new Headers(init?.headers).get('X-Api-Key')).toBe('news-key');
    });

    it('ranks headlines from the last two days by popularity', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-01T02:30:00Z'));
      const fetchMock = stubFetch({
        'newsapi.org': () => json(newsResponse(1)),
      });

      await briefing.fetchNews();

      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get('sortBy')).toBe('popularity');
      expect(url.searchParams.get('from')).toBe('2026-10-30T02:30:00.000Z');
    });

    it('skips articles NewsAPI has removed', async () => {
      const response = newsResponse(3);
      response.articles[0].title = '[Removed]';
      stubFetch({ 'newsapi.org': () => json(response) });

      await expect(briefing.fetchNews()).resolves.toBe(
        '1. Headline 2 (Source 2)\n2. Headline 3 (Source 3)',
      );
    });

    it('says so when no headlines match', async () => {
      stubFetch({ 'newsapi.org': () => json(newsResponse(0)) });

      await expect(briefing.fetchNews()).resolves.toBe('No headlines today');
    });

    it.each(failures)(
      'returns "News unavailable" when the API %s',
      async (_, route) => {
        stubFetch({ 'newsapi.org': route });

        await expect(briefing.fetchNews()).resolves.toBe('News unavailable');
      },
    );
  });

  describe('fetchAll()', () => {
    it('starts all three fetches before any of them finishes', async () => {
      const pending: (() => void)[] = [];
      const heldUntilReleased =
        (body: unknown): Route =>
        () =>
          new Promise((resolve) => pending.push(() => resolve(json(body))));
      const fetchMock = stubFetch({
        'api.openweathermap.org': heldUntilReleased(weatherResponse),
        'newsapi.org': heldUntilReleased(newsResponse(1)),
        'oauth2.googleapis.com': heldUntilReleased({
          access_token: 'access-token',
        }),
        'www.googleapis.com': () => json({ items: [] }),
      });

      const result = briefing.fetchAll();

      await vi.waitFor(() => expect(pending).toHaveLength(3));
      expect(
        fetchMock.mock.calls.map(([input]) => new URL(input).host).sort(),
      ).toEqual([
        'api.openweathermap.org',
        'newsapi.org',
        'oauth2.googleapis.com',
      ]);

      pending.forEach((release) => release());
      await expect(result).resolves.toEqual({
        weather: 'Pune: 28°C, clear sky (feels like 30°C, humidity 40%)',
        news: '1. Headline 1 (Source 1)',
        calendar: 'No events today',
      });
    });

    it('keeps the other sections when one source fails', async () => {
      stubFetch({
        'api.openweathermap.org': () => json(weatherResponse),
        'newsapi.org': () => json({ message: 'rate limited' }, 429),
        'oauth2.googleapis.com': () => json({ access_token: 'access-token' }),
        'www.googleapis.com': () => json({ items: [] }),
      });

      await expect(briefing.fetchAll()).resolves.toEqual({
        weather: 'Pune: 28°C, clear sky (feels like 30°C, humidity 40%)',
        news: 'News unavailable',
        calendar: 'No events today',
      });
    });
  });

  describe('a source that hangs', () => {
    it('falls back after 10 seconds without holding up the others', async () => {
      vi.useFakeTimers();
      stubFetch({
        'api.openweathermap.org': (_, init) =>
          new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(init.signal!.reason),
            ),
          ),
        'newsapi.org': () => json(newsResponse(1)),
        'oauth2.googleapis.com': () => json({ access_token: 'access-token' }),
        'www.googleapis.com': () => json({ items: [] }),
      });

      const result = briefing.fetchAll();
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(result).resolves.toEqual({
        weather: 'Weather unavailable',
        news: '1. Headline 1 (Source 1)',
        calendar: 'No events today',
      });
    });
  });

  describe('fetchCalendar()', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // 08:00 IST
      vi.setSystemTime(new Date('2026-11-01T02:30:00Z'));
    });

    it("returns today's events in the configured timezone", async () => {
      const fetchMock = stubFetch({
        'oauth2.googleapis.com': () => json({ access_token: 'access-token' }),
        'www.googleapis.com': () =>
          json({
            items: [
              { summary: 'Diwali', start: { date: '2026-11-01' } },
              {
                summary: 'Standup',
                start: { dateTime: '2026-11-01T04:00:00Z' },
                end: { dateTime: '2026-11-01T04:30:00Z' },
              },
            ],
          }),
      });

      await expect(briefing.fetchCalendar()).resolves.toBe(
        'All day: Diwali\n09:30–10:00 Standup',
      );

      const [tokenInput, tokenInit] = fetchMock.mock.calls[0];
      expect(new URL(tokenInput).pathname).toBe('/token');
      expect(Object.fromEntries(tokenInit?.body as URLSearchParams)).toEqual({
        client_id: 'client-id',
        client_secret: 'client-secret',
        refresh_token: 'refresh-token',
        grant_type: 'refresh_token',
      });

      const [eventsInput, eventsInit] = fetchMock.mock.calls[1];
      const url = new URL(eventsInput);
      expect(url.pathname).toBe('/calendar/v3/calendars/primary/events');
      expect(url.searchParams.get('timeMin')).toBe('2026-11-01T00:00:00+05:30');
      expect(url.searchParams.get('timeMax')).toBe('2026-11-02T00:00:00+05:30');
      expect(url.searchParams.get('singleEvents')).toBe('true');
      expect(url.searchParams.get('orderBy')).toBe('startTime');
      expect(new Headers(eventsInit?.headers).get('Authorization')).toBe(
        'Bearer access-token',
      );
    });

    it('says so when the day has no events', async () => {
      stubFetch({
        'oauth2.googleapis.com': () => json({ access_token: 'access-token' }),
        'www.googleapis.com': () => json({ items: [] }),
      });

      await expect(briefing.fetchCalendar()).resolves.toBe('No events today');
    });

    it.each(failures)(
      'returns "Calendar unavailable" when the token exchange %s',
      async (_, route) => {
        stubFetch({ 'oauth2.googleapis.com': route });

        await expect(briefing.fetchCalendar()).resolves.toBe(
          'Calendar unavailable',
        );
      },
    );

    it.each(failures)(
      'returns "Calendar unavailable" when the Calendar API %s',
      async (_, route) => {
        stubFetch({
          'oauth2.googleapis.com': () => json({ access_token: 'access-token' }),
          'www.googleapis.com': route,
        });

        await expect(briefing.fetchCalendar()).resolves.toBe(
          'Calendar unavailable',
        );
      },
    );
  });
});
