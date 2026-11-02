import { json } from './http.js';

/** A Google Tasks API task, as the fake stores it. */
export interface GoogleTask {
  id: string;
  title: string;
  status: 'needsAction' | 'completed';
  /** Orders siblings: lexicographically, as Google's zero-padded strings. */
  position: string;
  parent?: string;
  /** The due date at midnight UTC, as Google stores it: it keeps no time. */
  due?: string;
}

/** An open task, positioned in the order the tasks are given. */
export function googleTask(
  index: number,
  title: string,
  fields: Partial<GoogleTask> = {},
): GoogleTask {
  return {
    id: `t${index}`,
    title,
    status: 'needsAction',
    position: String(index).padStart(20, '0'),
    ...fields,
  };
}

/**
 * Stubs Google OAuth and a Google Tasks default list holding `tasks`, which
 * insert and patch requests change. With `oauthStatus` or `tasksStatus`,
 * OAuth or Google Tasks answers every request with that error status.
 */
export function stubTasksApis({
  tasks = [],
  oauthStatus,
  tasksStatus,
}: {
  tasks?: GoogleTask[];
  oauthStatus?: number;
  tasksStatus?: number;
} = {}) {
  let nextId = 1000;
  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.host === 'oauth2.googleapis.com') {
      return Promise.resolve(
        oauthStatus
          ? json({ error: 'invalid_grant' }, oauthStatus)
          : json({ access_token: 'access-token' }),
      );
    }
    if (url.host !== 'tasks.googleapis.com') {
      throw new Error(`Unexpected request to ${url.host}`);
    }
    if (tasksStatus)
      return Promise.resolve(json({ error: 'failed' }, tasksStatus));

    const base = '/tasks/v1/lists/@default/tasks';
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    if (url.pathname === base && method === 'GET') {
      const showCompleted = url.searchParams.get('showCompleted') !== 'false';
      const matching = tasks.filter(
        (t) => showCompleted || t.status !== 'completed',
      );
      // Pages as the real API does: 20 by default, at most 100.
      const size = Math.min(
        Number(url.searchParams.get('maxResults') ?? 20),
        100,
      );
      const start = Number(url.searchParams.get('pageToken') ?? 0);
      const end = start + size;
      return Promise.resolve(
        json({
          kind: 'tasks#tasks',
          items: matching.slice(start, end),
          ...(end < matching.length && { nextPageToken: String(end) }),
        }),
      );
    }
    if (url.pathname === base && method === 'POST') {
      // Google puts a new task first among its siblings.
      const task: GoogleTask = {
        id: `t${nextId++}`,
        title: body.title,
        status: 'needsAction',
        position: '0'.repeat(20),
      };
      tasks.unshift(task);
      return Promise.resolve(json(task));
    }
    const id = decodeURIComponent(url.pathname.slice(base.length + 1));
    const task = tasks.find((t) => t.id === id);
    if (method === 'PATCH' && task) {
      Object.assign(task, body);
      return Promise.resolve(json(task));
    }
    return Promise.resolve(json({ error: 'not found' }, 404));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, tasks };
}
