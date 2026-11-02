import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Telegraf, Telegram } from 'telegraf';
import {
  callsTo as telegramCalls,
  commandUpdate,
  fakeBotInfo,
} from '../../test/fakes/telegram.js';
import { googleTask, stubTasksApis } from '../../test/fakes/tasks.js';
import { TasksModule } from './tasks.module.js';

const testEnv = {
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
};

describe('TasksModule', () => {
  let app: INestApplication;
  let bot: Telegraf;
  let callApi: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({ message_id: 100 } as never);
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => testEnv],
        }),
        TasksModule,
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    bot = app.get(Telegraf);
    fakeBotInfo(bot);
  });

  afterEach(async () => {
    await app?.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Texts of the messages sent to the user, in order. */
  const sentTexts = () =>
    telegramCalls(callApi, 'sendMessage').map((m) => m.text as string);

  const send = (text: string) => bot.handleUpdate(commandUpdate(42, text));

  describe('/task list', () => {
    it('sends the open tasks as a numbered list', async () => {
      stubTasksApis({
        tasks: [
          googleTask(1, 'Buy milk'),
          googleTask(2, 'Old chore', { status: 'completed' }),
          googleTask(3, 'Call Asha'),
        ],
      });

      await send('/task list');

      expect(sentTexts()).toEqual(['1. Buy milk\n2. Call Asha']);
    });

    it('orders tasks as Google Tasks shows them, subtasks under their parent', async () => {
      stubTasksApis({
        tasks: [
          googleTask(3, 'Pay rent'),
          googleTask(5, 'Pack', { parent: 't1' }),
          googleTask(1, 'Plan trip'),
          googleTask(4, 'Book flights', { parent: 't1' }),
        ],
      });

      await send('/task list');

      expect(sentTexts()).toEqual([
        '1. Plan trip\n   2. Book flights\n   3. Pack\n4. Pay rent',
      ]);
    });

    it('lists open subtasks of a completed task last, in their order', async () => {
      stubTasksApis({
        tasks: [
          googleTask(1, 'Trip', { status: 'completed' }),
          googleTask(3, 'Unpack', { parent: 't1' }),
          googleTask(2, 'Pay rent'),
          googleTask(1, 'Expense it', { parent: 't1', id: 't9' }),
          googleTask(4, 'Call Asha'),
        ],
      });

      await send('/task list');

      expect(sentTexts()).toEqual([
        '1. Pay rent\n2. Call Asha\n3. Expense it\n4. Unpack',
      ]);
    });

    it('lists every open task, however many pages Google returns', async () => {
      stubTasksApis({
        tasks: Array.from({ length: 250 }, (_, i) =>
          googleTask(i + 1, `Task ${i + 1}`),
        ),
      });

      await send('/task list');

      const lines = sentTexts().join('\n').split('\n');
      expect(lines).toHaveLength(250);
      expect(lines.at(-1)).toBe('250. Task 250');
    });

    it('says so when there are no open tasks', async () => {
      stubTasksApis({
        tasks: [googleTask(1, 'Old chore', { status: 'completed' })],
      });

      await send('/task list');

      expect(sentTexts()).toEqual(['No open tasks.']);
    });
  });

  describe('/task add', () => {
    it('creates the task in Google Tasks and confirms', async () => {
      const { tasks } = stubTasksApis({ tasks: [googleTask(1, 'Buy milk')] });

      await send('/task add Renew passport  ');

      expect(tasks.map((t) => t.title)).toEqual(['Renew passport', 'Buy milk']);
      expect(sentTexts()).toEqual(['Added: Renew passport']);
    });
  });

  it.each(['/task', '/task remove 1', '/task add  '])(
    'replies to %j with how to use /task, changing nothing',
    async (command) => {
      const { fetchMock } = stubTasksApis({ tasks: [googleTask(1, 'Milk')] });

      await send(command);

      expect(sentTexts()).toEqual([
        'Usage:\n/task list\n/task add <text>\n/task done <n>',
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(['/task list', '/task add Buy milk'])(
    'apologises for %j when Google Tasks is unavailable',
    async (command) => {
      stubTasksApis({ tasksStatus: 503 });

      await send(command);

      expect(sentTexts()).toEqual([
        "Sorry, I couldn't reach Google Tasks. Try again later.",
      ]);
    },
  );

  it('apologises for /task done when Google Tasks becomes unavailable', async () => {
    stubTasksApis({ tasks: [googleTask(1, 'Buy milk')] });
    await send('/task list');
    stubTasksApis({ tasksStatus: 503 });

    await send('/task done 1');

    expect(sentTexts().at(-1)).toBe(
      "Sorry, I couldn't reach Google Tasks. Try again later.",
    );
  });

  it.each([
    ['the refresh token is revoked', { oauthStatus: 400 }],
    ['the token lacks the tasks scope', { tasksStatus: 403 }],
    ['the token is rejected', { tasksStatus: 401 }],
  ])(
    "says to fix the credentials when %s, since retrying won't help",
    async (_, failure) => {
      stubTasksApis(failure);

      await send('/task list');

      expect(sentTexts()).toEqual([
        'Google Tasks refused my access. Check that GOOGLE_REFRESH_TOKEN is valid and has the tasks scope.',
      ]);
    },
  );

  describe('/task done', () => {
    it('completes task n from the last /task list and confirms', async () => {
      const { tasks } = stubTasksApis({
        tasks: [googleTask(1, 'Buy milk'), googleTask(2, 'Call Asha')],
      });
      await send('/task list');

      await send('/task done 2');

      expect(tasks.map((t) => [t.title, t.status])).toEqual([
        ['Buy milk', 'needsAction'],
        ['Call Asha', 'completed'],
      ]);
      expect(sentTexts().at(-1)).toBe('Done: Call Asha');
    });

    it('keeps the numbers from /task list even after a task is added', async () => {
      const { tasks } = stubTasksApis({ tasks: [googleTask(1, 'Buy milk')] });
      await send('/task list');
      await send('/task add Renew passport');

      await send('/task done 1');

      expect(tasks.find((t) => t.title === 'Buy milk')?.status).toBe(
        'completed',
      );
      expect(tasks.find((t) => t.title === 'Renew passport')?.status).toBe(
        'needsAction',
      );
    });

    it.each(['3', '0', 'two', '1.5', ''])(
      'points to /task list when %j is not a listed task number',
      async (number) => {
        const { tasks } = stubTasksApis({
          tasks: [googleTask(1, 'Buy milk'), googleTask(2, 'Call Asha')],
        });
        await send('/task list');

        await send(`/task done ${number}`);

        expect(tasks.every((t) => t.status === 'needsAction')).toBe(true);
        expect(sentTexts().at(-1)).toBe(
          "There's no task with that number. Send /task list to see your tasks.",
        );
      },
    );

    it('points to /task list when the task was deleted since it was listed', async () => {
      const { tasks } = stubTasksApis({ tasks: [googleTask(1, 'Buy milk')] });
      await send('/task list');
      tasks.splice(0);

      await send('/task done 1');

      expect(sentTexts().at(-1)).toBe(
        'That task is no longer in Google Tasks. Send /task list to see your tasks.',
      );
    });

    it('points to /task list when nothing has been listed yet', async () => {
      const { tasks } = stubTasksApis({ tasks: [googleTask(1, 'Buy milk')] });

      await send('/task done 1');

      expect(tasks[0].status).toBe('needsAction');
      expect(sentTexts()).toEqual([
        "There's no task with that number. Send /task list to see your tasks.",
      ]);
    });
  });
});
