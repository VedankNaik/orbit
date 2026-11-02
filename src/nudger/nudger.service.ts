import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { calendarEvents, clockTime, eventTitle } from '../google/calendar.js';
import { withTimeout } from '../http/with-timeout.js';
import { GoogleTasksService } from '../tasks/google-tasks.service.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { todayIn } from '../time/today.js';
import { MEETING_LEAD_MINUTES } from './meeting-lead.js';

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

/** What's been alerted on, as saved to NUDGER_STATE_FILE. */
interface SavedState {
  day: string;
  /** Each key alerted on, with its forgetAt, or null if it has none. */
  alerted: [string, number | null][];
}

// Bounds the Calendar fetch, so a hung API can't stall the check.
const FETCH_TIMEOUT_MS = 10_000;
const MINUTE_MS = 60_000;
// How far ahead a meeting is alerted.
const MEETING_LEAD_MS = MEETING_LEAD_MINUTES * MINUTE_MS;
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
export class NudgerService implements OnModuleInit {
  private readonly logger = new Logger(NudgerService.name);
  /** Keys of what's been alerted on, each with its Alert's forgetAt. */
  private alerted = new Map<string, number | undefined>();
  /** The day `alerted` covers; a new day forgets what's due a daily alert. */
  private alertedDay = '';
  /** The state last written to NUDGER_STATE_FILE, to skip unchanged writes. */
  private saved = '';

  constructor(
    private readonly telegram: TelegramService,
    private readonly config: ConfigService<Env, true>,
    private readonly tasks: GoogleTasksService,
  ) {}

  /** Picks up what was alerted on before a restart. */
  async onModuleInit(): Promise<void> {
    let json: string;
    try {
      json = await readFile(this.stateFile(), 'utf8');
    } catch {
      // Not there yet: nothing's been alerted on.
      return;
    }
    try {
      const { day, alerted } = JSON.parse(json) as SavedState;
      this.alertedDay = day;
      this.alerted = new Map(
        alerted.map(([key, forgetAt]) => [key, forgetAt ?? undefined]),
      );
      this.saved = json;
    } catch (err) {
      this.logger.warn(
        `Nudger state unreadable, starting afresh: ${String(err)}`,
      );
    }
  }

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
    await this.save();
  }

  /**
   * Writes what's been alerted on to NUDGER_STATE_FILE if it's changed. A
   * failed write is logged; it's retried on the next check.
   */
  private async save(): Promise<void> {
    const state: SavedState = {
      day: this.alertedDay,
      alerted: [...this.alerted].map(([key, forgetAt]) => [
        key,
        forgetAt ?? null,
      ]),
    };
    const json = JSON.stringify(state);
    if (json === this.saved) return;
    const file = this.stateFile();
    try {
      await mkdir(dirname(file), { recursive: true });
      // Written whole then swapped in, so a crash can't leave it half-written.
      await writeFile(`${file}.tmp`, json);
      await rename(`${file}.tmp`, file);
      this.saved = json;
    } catch (err) {
      this.logger.warn(`Nudger state failed to save: ${String(err)}`);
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
    const items = await withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      calendarEvents(
        this.config,
        new Date(now).toISOString(),
        new Date(now + MEETING_LEAD_MS).toISOString(),
        signal,
      ),
    );

    const timeFormat = clockTime(this.timeZone());
    return items.flatMap((event) => {
      // All-day events have no start time to warn ahead of.
      if (!event.start.dateTime) return [];
      const start = new Date(event.start.dateTime);
      // The API also returns meetings already under way.
      if (start.getTime() <= now) return [];
      const minutes = Math.round((start.getTime() - now) / MINUTE_MS);
      return [
        {
          key: `event:${event.id}`,
          forgetAt: start.getTime(),
          text: `Meeting in ${minutes} min: ${eventTitle(event)} at ${timeFormat.format(start)}`,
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
    // Times each text has been seen, so identical items get their own keys.
    const seen = new Map<string, number>();
    return markdown.split(/\r?\n/).flatMap((line) => {
      const text = line.match(OPEN_TODO)?.[1];
      const due = text?.match(TODO_DATE)?.[1];
      if (!text || !due || !isRealDay(due) || due >= today) return [];
      const n = (seen.get(text) ?? 0) + 1;
      seen.set(text, n);
      return [{ key: `todo:${n}:${text}`, text: `Overdue todo: ${text}` }];
    });
  }

  private stateFile(): string {
    return this.config.get('NUDGER_STATE_FILE', { infer: true });
  }

  private timeZone(): string {
    return this.config.get('TZ', { infer: true });
  }

  private today(): string {
    return todayIn(this.timeZone());
  }
}

/** Whether a YYYY-MM-DD date exists, unlike 2026-02-30. */
function isRealDay(day: string): boolean {
  const date = new Date(`${day}T00:00:00Z`);
  return !isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

/** A YYYY-MM-DD date as "1 Nov". */
function formatDay(day: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${day}T00:00:00Z`));
}
