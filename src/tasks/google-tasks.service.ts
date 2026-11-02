import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { googleRequest, googleToken } from '../google/google-api.js';
import { HttpError } from '../http/get-json.js';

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
  // Present while more pages remain.
  nextPageToken?: string;
}

const TASKS_API = 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks';
// The API's maximum page size.
const PAGE_SIZE = 100;

/** Reads and changes the user's default Google Tasks list. */
@Injectable()
export class GoogleTasksService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /** The open tasks, in the order Google Tasks shows them. */
  async open(): Promise<Task[]> {
    const token = await googleToken(this.config);
    const items: TaskResponse[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL(TASKS_API);
      url.searchParams.set('showCompleted', 'false');
      url.searchParams.set('maxResults', String(PAGE_SIZE));
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const page = await googleRequest<ListResponse>(url, token);
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return inListOrder(items);
  }

  /** Creates an open task titled `title`, first in the list. */
  async add(title: string): Promise<void> {
    await googleRequest(new URL(TASKS_API), await googleToken(this.config), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
  }

  /**
   * Marks the task with id `id` completed. Returns false if it no longer
   * exists, say because it was deleted in Google Tasks.
   */
  async complete(id: string): Promise<boolean> {
    try {
      await googleRequest(
        new URL(`${TASKS_API}/${encodeURIComponent(id)}`),
        await googleToken(this.config),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'completed' }),
        },
      );
      return true;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return false;
      throw err;
    }
  }
}

/**
 * `items` in the order Google Tasks shows them, which the API doesn't return
 * them in: top-level tasks by position, each followed by its subtasks by
 * position. Subtasks whose parent isn't open come last as top-level tasks:
 * a position only orders siblings, so they have no place among the rest.
 */
function inListOrder(items: TaskResponse[]): Task[] {
  const compare = (a = '', b = '') => (a < b ? -1 : a > b ? 1 : 0);
  const byPosition = (a: TaskResponse, b: TaskResponse) =>
    compare(a.position, b.position);
  const ids = new Set(items.map((item) => item.id));
  const subtasksOf = (parentId: string) =>
    items
      .filter((item) => item.parent === parentId)
      .sort(byPosition)
      .map(({ id, title }) => ({ id, title, subtask: true }));
  const orphans = items
    .filter((item) => item.parent && !ids.has(item.parent))
    .sort((a, b) => compare(a.parent, b.parent) || byPosition(a, b))
    .map(({ id, title }) => ({ id, title, subtask: false }));
  return [
    ...items
      .filter((item) => !item.parent)
      .sort(byPosition)
      .flatMap(({ id, title }) => [
        { id, title, subtask: false },
        ...subtasksOf(id),
      ]),
    ...orphans,
  ];
}
