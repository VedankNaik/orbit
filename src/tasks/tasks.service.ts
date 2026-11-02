import { Injectable } from '@nestjs/common';
import { GoogleTasksService, type Task } from './google-tasks.service.js';

const USAGE = 'Usage:\n/task list\n/task add <text>\n/task done <n>';

/** Answers the /task commands from the user's Google Tasks. */
@Injectable()
export class TasksService {
  /** The tasks as the last /task list numbered them, so /task done n means them. */
  private listed: Task[] = [];

  constructor(private readonly google: GoogleTasksService) {}

  /** Runs `/task <args>` and returns the reply for the user. */
  async run(args: string): Promise<string> {
    const [, subcommand = '', rest = ''] =
      args.match(/^(\S*)\s*([\s\S]*)$/) ?? [];
    const text = rest.trim();
    switch (subcommand.toLowerCase()) {
      case 'list':
        return this.list();
      case 'add':
        return text ? this.add(text) : USAGE;
      case 'done':
        return this.done(text);
    }
    return USAGE;
  }

  /** The open tasks as a numbered list. */
  private async list(): Promise<string> {
    const tasks = await this.google.open();
    this.listed = tasks;
    if (tasks.length === 0) return 'No open tasks.';
    return tasks
      .map((task, i) => `${task.subtask ? '   ' : ''}${i + 1}. ${task.title}`)
      .join('\n');
  }

  /** Creates a task titled `title` and confirms it. */
  private async add(title: string): Promise<string> {
    await this.google.add(title);
    return `Added: ${title}`;
  }

  /** Completes the task the last /task list numbered `n`, if `n` is one. */
  private async done(n: string): Promise<string> {
    const task = /^\d+$/.test(n) ? this.listed[Number(n) - 1] : undefined;
    if (!task) {
      return "There's no task with that number. Send /task list to see your tasks.";
    }
    await this.google.complete(task.id);
    return `Done: ${task.title}`;
  }
}
