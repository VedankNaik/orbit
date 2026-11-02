import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { getJson } from '../http/get-json.js';
import { googleAccessToken } from './access-token.js';

/** An event in the user's primary Google Calendar. */
export interface CalendarEvent {
  id: string;
  summary?: string;
  // Timed events carry dateTime; all-day events carry date only.
  start: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

const EVENTS_API =
  'https://www.googleapis.com/calendar/v3/calendars/primary/events';

/**
 * Events that overlap `timeMin`..`timeMax` (RFC 3339), recurring ones
 * expanded, in start order. Includes events already under way at `timeMin`.
 */
export async function calendarEvents(
  config: ConfigService<Env, true>,
  timeMin: string,
  timeMax: string,
  signal?: AbortSignal,
): Promise<CalendarEvent[]> {
  const accessToken = await googleAccessToken(config, signal);
  const url = new URL(EVENTS_API);
  url.searchParams.set('timeMin', timeMin);
  url.searchParams.set('timeMax', timeMax);
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  const { items } = await getJson<{ items: CalendarEvent[] }>(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  });
  return items;
}

/** An event's title, or "(No title)" for an untitled one. */
export function eventTitle(event: CalendarEvent): string {
  return event.summary ?? '(No title)';
}

/** Formats a time as 24-hour "HH:MM" in `timeZone`. */
export function clockTime(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}
