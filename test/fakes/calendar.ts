import { json } from './http.js';

/** A Google Calendar API event, as the fake stores it. */
export interface CalendarEvent {
  id: string;
  summary?: string;
  // Timed events carry dateTime; all-day events carry date only.
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
}

/** A timed event `title` running `minutes` long from `start`. */
export function calendarEvent(
  id: string,
  title: string,
  start: Date,
  minutes = 30,
): CalendarEvent {
  return {
    id,
    summary: title,
    start: { dateTime: start.toISOString() },
    end: {
      dateTime: new Date(start.getTime() + minutes * 60_000).toISOString(),
    },
  };
}

/**
 * Answers a request to the primary calendar's events with those of `events`
 * that overlap timeMin..timeMax, as the real API filters them: an event
 * counts if it ends after timeMin and starts before timeMax.
 */
export function calendarResponse(url: URL, events: CalendarEvent[]): Response {
  if (url.pathname !== '/calendar/v3/calendars/primary/events') {
    return json({ error: 'not found' }, 404);
  }
  const timeMin = url.searchParams.get('timeMin');
  const timeMax = url.searchParams.get('timeMax');
  const at = (time: { dateTime?: string; date?: string }) =>
    new Date(time.dateTime ?? `${time.date}T00:00:00Z`).getTime();
  const items = events.filter(
    (e) =>
      (!timeMin || at(e.end) > new Date(timeMin).getTime()) &&
      (!timeMax || at(e.start) < new Date(timeMax).getTime()),
  );
  return json({ kind: 'calendar#events', items });
}
