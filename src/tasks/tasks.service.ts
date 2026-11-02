import { Injectable } from '@nestjs/common';
import { GoogleTasksService, type Task } from './google-tasks.service.js';

/** A /task subcommand: its usage line and what it replies with. */
interface Subcommand {
  usage: string;
  /** Passed the trimmed text after the subcommand; undefined means misuse. */
  run: (text: string) => Promise<string> | undefined;
}

const LIST_FIRST = 'Send /task list to see your tasks.';

/** Answers the /task commands from the user's Google Tasks. */
@Injectable()
export class TasksService {
  /** The tasks as the last /task list numbered them, so /task done n means them. */
  private listed: Task[] = [];

  private readonly subcommands: Record<string, Subcommand> = {
    list: { usage: '/task list', run: () => this.list() },
    add: {
      usage: '/task add <text>',
      run: (text) => (text ? this.add(text) : undefined),
    },
    done: { usage: '/task done <n>', run: (text) => this.done(text) },
  };

  constructor(private readonly google: GoogleTasksService) {}

  /** Runs `/task <args>` and returns the reply for the user. */
  async run(args: string): Promise<string> {
    const [, name = '', rest = ''] = args.match(/^(\S*)\s*([\s\S]*)$/) ?? [];
    const subcommand = Object.hasOwn(this.subcommands, name.toLowerCase())
      ? this.subcommands[name.toLowerCase()]
      : undefined;
    return (await subcommand?.run(rest.trim())) ?? this.usage();
  }

  private usage(): string {
    const lines = Object.values(this.subcommands).map((s) => s.usage);
    return ['Usage:', ...lines].join('\n');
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
    if (!task) return `There's no task with that number. ${LIST_FIRST}`;
    if (!(await this.google.complete(task.id))) {
      return `That task is no longer in Google Tasks. ${LIST_FIRST}`;
    }
    return `Done: ${task.title}`;
  }
}
