import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { googleAccessToken } from '../google/access-token.js';
import { getJson } from '../http/get-json.js';
import { withTimeout } from '../http/with-timeout.js';

/** A Task in the user's default Google Tasks list. */
export interface Task {
  id: string;
  title: string;
  /** Whether it's nested under the task before it. */
  subtask: boolean;
}

interface TaskResponse {
  id: string;
  title: string;
  position: string;
  parent?: string;
}

interface ListResponse {
  // Omitted entirely when the list is empty.
  items?: TaskResponse[];
}

const TASKS_API = 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks';
// The API's maximum page size; more open tasks than this are left off.
const LIST_LIMIT = 100;
const FETCH_TIMEOUT_MS = 10_000;

/** Reads and changes the user's default Google Tasks list. */
@Injectable()
export class GoogleTasksService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /** The open tasks, in the order Google Tasks shows them. */
  async open(): Promise<Task[]> {
    const url = new URL(TASKS_API);
    url.searchParams.set('showCompleted', 'false');
    url.searchParams.set('maxResults', String(LIST_LIMIT));
    const { items = [] } = await this.request<ListResponse>(url);
    return inListOrder(items);
  }

  /** Creates an open task titled `title`, first in the list. */
  async add(title: string): Promise<void> {
    await this.request(new URL(TASKS_API), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
  }

  /** Marks the task with id `id` completed. */
  async complete(id: string): Promise<void> {
    await this.request(new URL(`${TASKS_API}/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    });
  }

  /** Calls the Google Tasks API, giving each request its own time limit. */
  private async request<T>(url: URL, init: RequestInit = {}) {
    const token = await withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      googleAccessToken(this.config, signal),
    );
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      getJson<T>(url, { ...init, headers, signal }),
    );
  }
}

/**
 * `items` in the order Google Tasks shows them, which the API doesn't return
 * them in: top-level tasks by position, each followed by its subtasks by
 * position. A subtask whose parent isn't open counts as top-level.
 */
function inListOrder(items: TaskResponse[]): Task[] {
  const byPosition = (a: TaskResponse, b: TaskResponse) =>
    a.position < b.position ? -1 : a.position > b.position ? 1 : 0;
  const ids = new Set(items.map((item) => item.id));
  const isTopLevel = (item: TaskResponse) =>
    !item.parent || !ids.has(item.parent);
  return items
    .filter(isTopLevel)
    .sort(byPosition)
    .flatMap((parent) => [
      { id: parent.id, title: parent.title, subtask: false },
      ...items
        .filter((item) => item.parent === parent.id)
        .sort(byPosition)
        .map(({ id, title }) => ({ id, title, subtask: true })),
    ]);
}
