import { readFile } from 'node:fs/promises';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { googleRequest, googleToken } from '../google/google-api.js';
import { GoogleTasksService } from '../tasks/google-tasks.service.js';
import { TelegramService } from '../telegram/telegram.service.js';

interface EventsResponse {
  items: {
    id: string;
    summary?: string;
    // Timed events carry dateTime; all-day events carry date only.
    start: { dateTime?: string; date?: string };
  }[];
}

/** Something to alert on: `key` identifies it so it's alerted only once. */
interface Alert {
  key: string;
  text: string;
  /**
   * When to forget it was alerted, in epoch ms: a meeting's start. Absent,
   * it's forgotten at midnight, so it's alerted again tomorrow.
   */
  forgetAt?: number;
}

const CALENDAR_API =
  'https://www.googleapis.com/calendar/v3/calendars/primary/events';
// How far ahead a meeting is alerted.
const MEETING_LEAD_MS = 15 * 60_000;
// An unchecked checkbox item ("- [ ] text" or "* [ ] text"), capturing its text.
const OPEN_TODO = /^\s*[-*+]\s+\[ \]\s+(.+?)\s*$/;
// A date in a todo's text, as YYYY-MM-DD.
const TODO_DATE = /\b(\d{4}-\d{2}-\d{2})\b/;

/**
 * Sends proactive Telegram alerts for upcoming meetings, overdue Tasks and
 * overdue items in the markdown todo file. Tasks and todos are separate lists:
 * the same title in both is alerted on for each.
 */
@Injectable()
export class NudgerService {
  private readonly logger = new Logger(NudgerService.name);
  /** Keys of what's been alerted on, each with its Alert's forgetAt. */
  private alerted = new Map<string, number | undefined>();
  /** The day `alerted` covers; a new day forgets what's due a daily alert. */
  private alertedDay = '';

  constructor(
    private readonly telegram: TelegramService,
    private readonly config: ConfigService<Env, true>,
    private readonly tasks: GoogleTasksService,
  ) {}

  /**
   * Alerts on every meeting starting within the next 15 minutes not yet
   * alerted on, and every overdue Task and todo not yet alerted on today.
   * Alerts that fail to send are logged and retried on the next check.
   */
  async check(): Promise<void> {
    this.forgetExpired();
    const sources = await Promise.all([
      this.withFallback('Google Calendar', () => this.meetingAlerts()),
      this.withFallback('Google Tasks', () => this.taskAlerts()),
      this.withFallback('Todo file', () => this.todoAlerts()),
    ]);
    for (const { key, text, forgetAt } of sources.flat()) {
      if (this.alerted.has(key)) continue;
      try {
        await this.telegram.send(text);
      } catch (err) {
        // Not remembered, so it's retried on the next check.
        this.logger.warn(`Alert failed to send: ${String(err)}`);
        continue;
      }
      this.alerted.set(key, forgetAt);
    }
  }

  /**
   * Forgets meetings that have started, which can no longer be alerted on,
   * and on a new day everything else. A meeting alerted just before midnight
   * is kept, so it isn't alerted twice.
   */
  private forgetExpired(): void {
    const now = Date.now();
    const today = this.today();
    const newDay = today !== this.alertedDay;
    this.alertedDay = today;
    for (const [key, forgetAt] of this.alerted) {
      if (forgetAt === undefined ? newDay : forgetAt <= now) {
        this.alerted.delete(key);
      }
    }
  }

  /**
   * The alerts `load` finds, or none if it fails, so one unavailable source
   * doesn't hold back the others' alerts.
   */
  private async withFallback(
    source: string,
    load: () => Promise<Alert[]>,
  ): Promise<Alert[]> {
    try {
      return await load();
    } catch (err) {
      this.logger.warn(`${source} check failed: ${String(err)}`);
      return [];
    }
  }

  private async meetingAlerts(): Promise<Alert[]> {
    const now = Date.now();
    const url = new URL(CALENDAR_API);
    url.searchParams.set('timeMin', new Date(now).toISOString());
    url.searchParams.set(
      'timeMax',
      new Date(now + MEETING_LEAD_MS).toISOString(),
    );
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('orderBy', 'startTime');
    const { items } = await googleRequest<EventsResponse>(
      url,
      await googleToken(this.config),
    );

    const timeFormat = new Intl.DateTimeFormat('en-GB', {
      timeZone: this.timeZone(),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return items.flatMap((event) => {
      // All-day events have no start time to warn ahead of.
      if (!event.start.dateTime) return [];
      const start = new Date(event.start.dateTime);
      // The API also returns meetings already under way.
      if (start.getTime() <= now) return [];
      const minutes = Math.round((start.getTime() - now) / 60_000);
      return [
        {
          key: `event:${event.id}`,
          forgetAt: start.getTime(),
          text: `Meeting in ${minutes} min: ${event.summary ?? '(No title)'} at ${timeFormat.format(start)}`,
        },
      ];
    });
  }

  private async taskAlerts(): Promise<Alert[]> {
    const today = this.today();
    return (await this.tasks.open()).flatMap(({ id, title, due }) =>
      due && due < today
        ? [
            {
              key: `task:${id}`,
              text: `Overdue task: ${title} (due ${formatDay(due)})`,
            },
          ]
        : [],
    );
  }

  /** Unchecked items in TODO_FILE dated before today. */
  private async todoAlerts(): Promise<Alert[]> {
    const today = this.today();
    const markdown = await readFile(
      this.config.get('TODO_FILE', { infer: true }),
      'utf8',
    );
    return markdown.split(/\r?\n/).flatMap((line) => {
      const text = line.match(OPEN_TODO)?.[1];
      const due = text?.match(TODO_DATE)?.[1];
      if (!text || !due || due >= today) return [];
      return [{ key: `todo:${text}`, text: `Overdue todo: ${text}` }];
    });
  }

  private timeZone(): string {
    return this.config.get('TZ', { infer: true });
  }

  /** Today's date in TZ, as YYYY-MM-DD. */
  private today(): string {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.timeZone(),
    }).format(new Date());
  }
}

/** A YYYY-MM-DD date as "1 Nov". */
function formatDay(day: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${day}T00:00:00Z`));
}
