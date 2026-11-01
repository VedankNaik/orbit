import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../config/env.validation.js';
import { TelegramService } from '../telegram/telegram.service.js';

/** Raw text for each Briefing section, or "<Section> unavailable". */
export interface BriefingData {
  weather: string;
  news: string;
  calendar: string;
}

interface WeatherResponse {
  name: string;
  weather: { description: string }[];
  main: { temp: number; feels_like: number; humidity: number };
}

interface NewsResponse {
  articles: { title: string; source: { name: string } }[];
}

interface CalendarResponse {
  items: {
    summary?: string;
    // Timed events carry dateTime; all-day events carry date only.
    start: { dateTime?: string; date?: string };
    end?: { dateTime?: string; date?: string };
  }[];
}

const NEWS_QUERY = 'AI OR tech OR "software engineering"';
const NEWS_COUNT = 5;
const NEWS_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

// Haiku keeps the daily summary cheap.
const BRIEFING_MODEL = 'claude-haiku-5-5';
// Covers Haiku's thinking plus a few hundred words of Briefing.
const BRIEFING_MAX_TOKENS = 4096;
const BRIEFING_PROMPT = `You write the user's morning Briefing, read on a phone in Telegram.

Write plain text with no Markdown. Give exactly three sections in this order, each starting with its label on a line of its own: Weather, News, Calendar. Keep each section short and scannable: a sentence or two for Weather, one line per headline for News, one line per event for Calendar.

Use only the data provided; never add facts. If a section's data says it is unavailable, say so in that section.`;

@Injectable()
export class BriefingService {
  private readonly logger = new Logger(BriefingService.name);

  constructor(
    private readonly telegram: TelegramService,
    private readonly config: ConfigService<Env, true>,
    private readonly anthropic: Anthropic,
  ) {}

  /** Builds today's Briefing, sends it to Telegram and returns its text. */
  async run(): Promise<string> {
    const message = await this.summarise(await this.fetchAll());
    await this.telegram.send(message);
    return message;
  }

  /** Fetches every section in parallel. Never rejects: see withFallback. */
  async fetchAll(): Promise<BriefingData> {
    const [weather, news, calendar] = await Promise.all([
      this.fetchWeather(),
      this.fetchNews(),
      this.fetchCalendar(),
    ]);
    return { weather, news, calendar };
  }

  fetchWeather(): Promise<string> {
    return this.withFallback('Weather', (signal) => this.loadWeather(signal));
  }

  fetchNews(): Promise<string> {
    return this.withFallback('News', (signal) => this.loadNews(signal));
  }

  fetchCalendar(): Promise<string> {
    return this.withFallback('Calendar', (signal) => this.loadCalendar(signal));
  }

  /** Has Claude turn the raw section data into the Briefing's text. */
  private async summarise(data: BriefingData): Promise<string> {
    const response = await this.anthropic.messages.create({
      model: BRIEFING_MODEL,
      max_tokens: BRIEFING_MAX_TOKENS,
      // A short rewrite of given data: little reasoning needed.
      output_config: { effort: 'low' },
      system: BRIEFING_PROMPT,
      messages: [
        {
          role: 'user',
          content:
            `<weather>\n${data.weather}\n</weather>\n` +
            `<news>\n${data.news}\n</news>\n` +
            `<calendar>\n${data.calendar}\n</calendar>`,
        },
      ],
    });

    const text = response.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('')
      .trim();
    // Refusals and truncated replies would deliver a broken Briefing.
    if (response.stop_reason !== 'end_turn' || !text) {
      throw new Error(
        `Claude returned no Briefing (stop_reason: ${response.stop_reason})`,
      );
    }
    return text;
  }

  /**
   * Runs a fetch, logging any failure and returning "<section> unavailable".
   * `signal` aborts after FETCH_TIMEOUT_MS so a hung API can't stall the
   * Briefing.
   */
  private async withFallback(
    section: string,
    load: (signal: AbortSignal) => Promise<string>,
  ): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        controller.abort(new Error(`timed out after ${FETCH_TIMEOUT_MS}ms`)),
      FETCH_TIMEOUT_MS,
    );
    try {
      return await load(controller.signal);
    } catch (err) {
      this.logger.warn(`${section} fetch failed: ${String(err)}`);
      return `${section} unavailable`;
    } finally {
      clearTimeout(timer);
    }
  }

  private async loadWeather(signal: AbortSignal): Promise<string> {
    const url = new URL('https://api.openweathermap.org/data/2.5/weather');
    url.searchParams.set('q', this.config.get('WEATHER_CITY', { infer: true }));
    url.searchParams.set(
      'appid',
      this.config.get('OPENWEATHER_API_KEY', { infer: true }),
    );
    url.searchParams.set('units', 'metric');

    const { name, weather, main } = await getJson<WeatherResponse>(url, {
      signal,
    });
    return (
      `${name}: ${Math.round(main.temp)}°C, ${weather[0].description} ` +
      `(feels like ${Math.round(main.feels_like)}°C, humidity ${main.humidity}%)`
    );
  }

  private async loadNews(signal: AbortSignal): Promise<string> {
    const url = new URL('https://newsapi.org/v2/everything');
    url.searchParams.set('q', NEWS_QUERY);
    url.searchParams.set('language', 'en');
    // Free-tier /everything search spans a month; keep "top" recent.
    url.searchParams.set(
      'from',
      new Date(Date.now() - NEWS_WINDOW_MS).toISOString(),
    );
    url.searchParams.set('sortBy', 'popularity');
    // Headroom for [Removed] articles filtered out below.
    url.searchParams.set('pageSize', String(NEWS_COUNT * 2));

    const { articles } = await getJson<NewsResponse>(url, {
      headers: { 'X-Api-Key': this.config.get('NEWSAPI_KEY', { infer: true }) },
      signal,
    });
    const headlines = articles
      // NewsAPI keeps taken-down articles in results with this placeholder.
      .filter((a) => a.title !== '[Removed]')
      .slice(0, NEWS_COUNT)
      .map((a, i) => `${i + 1}. ${a.title} (${a.source.name})`);
    return headlines.length ? headlines.join('\n') : 'No headlines today';
  }

  private async loadCalendar(signal: AbortSignal): Promise<string> {
    const timeZone = this.config.get('TZ', { infer: true });
    const accessToken = await this.googleAccessToken(signal);

    const url = new URL(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    );
    const { timeMin, timeMax } = todayBounds(timeZone);
    url.searchParams.set('timeMin', timeMin);
    url.searchParams.set('timeMax', timeMax);
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('orderBy', 'startTime');

    const { items } = await getJson<CalendarResponse>(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    });
    if (!items.length) return 'No events today';

    const timeFormat = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return items
      .map((event) => {
        const title = event.summary ?? '(No title)';
        if (!event.start.dateTime || !event.end?.dateTime) {
          return `All day: ${title}`;
        }
        const start = timeFormat.format(new Date(event.start.dateTime));
        const end = timeFormat.format(new Date(event.end.dateTime));
        return `${start}–${end} ${title}`;
      })
      .join('\n');
  }

  /** Exchanges the stored OAuth refresh token for a short-lived access token. */
  private async googleAccessToken(signal: AbortSignal): Promise<string> {
    const { access_token } = await getJson<{ access_token: string }>(
      new URL('https://oauth2.googleapis.com/token'),
      {
        method: 'POST',
        body: new URLSearchParams({
          client_id: this.config.get('GOOGLE_CLIENT_ID', { infer: true }),
          client_secret: this.config.get('GOOGLE_CLIENT_SECRET', {
            infer: true,
          }),
          refresh_token: this.config.get('GOOGLE_REFRESH_TOKEN', {
            infer: true,
          }),
          grant_type: 'refresh_token',
        }),
        signal,
      },
    );
    return access_token;
  }
}

/**
 * Today's midnight-to-midnight window in `timeZone`, as RFC 3339 timestamps.
 * Both ends use the current UTC offset, so a DST change today shifts the
 * window by the DST delta.
 */
function todayBounds(timeZone: string): { timeMin: string; timeMax: string } {
  const now = new Date();
  // en-CA formats as YYYY-MM-DD.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  const tomorrow = new Date(`${today}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);

  // "GMT+05:30", or bare "GMT" at UTC.
  const zoneName = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  })
    .formatToParts(now)
    .find((part) => part.type === 'timeZoneName')!.value;
  const offset = zoneName === 'GMT' ? '+00:00' : zoneName.slice(3);

  return {
    timeMin: `${today}T00:00:00${offset}`,
    timeMax: `${tomorrow.toISOString().slice(0, 10)}T00:00:00${offset}`,
  };
}

async function getJson<T>(url: URL, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${url.host} → ${res.status}`);
  }
  return (await res.json()) as T;
}
