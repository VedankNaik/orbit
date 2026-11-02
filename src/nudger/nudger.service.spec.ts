import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Telegraf, Telegram } from 'telegraf';
import {
  calendarEvent,
  calendarResponse,
  type CalendarEvent,
} from '../../test/fakes/calendar.js';
import { callsTo as telegramCalls } from '../../test/fakes/telegram.js';
import {
  googleTask,
  stubTasksApis,
  type GoogleTask,
} from '../../test/fakes/tasks.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { NudgerService } from './nudger.service.js';

// 10:00 IST on Monday 2 November 2026.
const NOW = new Date('2026-11-02T04:30:00Z');
const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000);

describe('NudgerService', () => {
  let app: INestApplication;
  let nudger: NudgerService;
  let callApi: ReturnType<typeof vi.spyOn>;
  let todoDir: string;
  let todoFile: string;
  let stateFile: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({ message_id: 100 } as never);
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    todoDir = await mkdtemp(join(tmpdir(), 'orbit-todo-'));
    todoFile = join(todoDir, 'todo.md');
    await writeFile(todoFile, '');
    stateFile = join(todoDir, 'state', 'nudger.json');
    await start();
  });

  afterEach(async () => {
    await app?.close();
    await rm(todoDir, { recursive: true, force: true });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Starts the app, as Orbit does on boot or after a restart. */
  async function start() {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              TELEGRAM_BOT_TOKEN: '123456:test-token',
              TELEGRAM_CHAT_ID: '42',
              GOOGLE_CLIENT_ID: 'client-id',
              GOOGLE_CLIENT_SECRET: 'client-secret',
              GOOGLE_REFRESH_TOKEN: 'refresh-token',
              TZ: 'Asia/Kolkata',
              TODO_FILE: todoFile,
              NUDGER_STATE_FILE: stateFile,
            }),
          ],
        }),
        TelegramModule,
        TasksModule,
      ],
      providers: [NudgerService],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    nudger = app.get(NudgerService);
  }

  /** Restarts the app, which forgets everything held in memory. */
  async function restart() {
    await app.close();
    await start();
  }

  /** Stubs Google Calendar holding `events` and Google Tasks holding `tasks`. */
  function stubGoogle({
    events = [],
    tasks = [],
    calendarStatus,
  }: {
    events?: CalendarEvent[];
    tasks?: GoogleTask[];
    calendarStatus?: number;
  } = {}) {
    const { fetchMock: tasksFetch } = stubTasksApis({ tasks });
    const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      if (url.host !== 'www.googleapis.com') return tasksFetch(input, init);
      return Promise.resolve(
        calendarStatus
          ? new Response('{}', { status: calendarStatus })
          : calendarResponse(url, events),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
  }

  /** Texts of the messages sent to the user, in order. */
  const sentTexts = () =>
    telegramCalls(callApi, 'sendMessage').map((m) => m.text as string);

  describe('meetings', () => {
    it('alerts on a meeting starting within 15 minutes', async () => {
      stubGoogle({
        events: [calendarEvent('e1', 'Standup', minutesFromNow(14))],
      });

      await nudger.check();

      expect(sentTexts()).toEqual(['Meeting in 14 min: Standup at 10:14']);
    });

    it('alerts on each meeting only once', async () => {
      stubGoogle({
        events: [calendarEvent('e1', 'Standup', minutesFromNow(14))],
      });
      await nudger.check();
      vi.setSystemTime(minutesFromNow(5));

      await nudger.check();

      expect(sentTexts()).toEqual(['Meeting in 14 min: Standup at 10:14']);
    });

    it('does not alert again after midnight on a meeting already alerted', async () => {
      // 23:55 IST, for a meeting at 00:05.
      vi.setSystemTime(new Date('2026-11-02T18:25:00Z'));
      stubGoogle({
        events: [calendarEvent('e1', 'Late call', minutesFromNow(10))],
      });
      await nudger.check();
      vi.setSystemTime(minutesFromNow(5));

      await nudger.check();

      expect(sentTexts()).toEqual(['Meeting in 10 min: Late call at 00:05']);
    });

    it('ignores meetings already under way, later ones and all-day events', async () => {
      stubGoogle({
        events: [
          calendarEvent('e1', 'Started', minutesFromNow(-5)),
          calendarEvent('e2', 'Later', minutesFromNow(16)),
          {
            id: 'e3',
            summary: 'Holiday',
            start: { date: '2026-11-02' },
            end: { date: '2026-11-03' },
          },
        ],
      });

      await nudger.check();

      expect(sentTexts()).toEqual([]);
    });
  });

  describe('Google Tasks', () => {
    it('alerts on open tasks due before today', async () => {
      stubGoogle({
        tasks: [
          googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' }),
          googleTask(2, 'Call Asha', { due: '2026-11-02T00:00:00.000Z' }),
          googleTask(3, 'Someday'),
          googleTask(4, 'Filed taxes', {
            due: '2026-10-01T00:00:00.000Z',
            status: 'completed',
          }),
        ],
      });

      await nudger.check();

      expect(sentTexts()).toEqual(['Overdue task: Pay rent (due 1 Nov)']);
    });

    it('alerts on an overdue task once a day, again after midnight', async () => {
      stubGoogle({
        tasks: [googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' })],
      });
      await nudger.check();
      // 23:59 IST, then 00:01 IST the next day.
      vi.setSystemTime(new Date('2026-11-02T18:29:00Z'));
      await nudger.check();
      vi.setSystemTime(new Date('2026-11-02T18:31:00Z'));

      await nudger.check();

      expect(sentTexts()).toEqual([
        'Overdue task: Pay rent (due 1 Nov)',
        'Overdue task: Pay rent (due 1 Nov)',
      ]);
    });
  });

  describe('todo file', () => {
    it('alerts on unchecked items dated before today', async () => {
      stubGoogle();
      await writeFile(
        todoFile,
        [
          '# Todo',
          '- [ ] Renew passport 2026-10-30',
          '- [ ] Book dentist 2026-11-02',
          '- [x] Pay rent 2026-10-01',
          '- [ ] Read more',
          'Pay tax 2026-10-01',
          '  * [ ] Back up laptop by 2026-11-01',
        ].join('\n'),
      );

      await nudger.check();

      expect(sentTexts()).toEqual([
        'Overdue todo: Renew passport 2026-10-30',
        'Overdue todo: Back up laptop by 2026-11-01',
      ]);
    });

    it('ignores items whose date is not a real date', async () => {
      stubGoogle();
      await writeFile(
        todoFile,
        '- [ ] Ship 2026-13-01\n- [ ] Pay 2026-02-30\n- [ ] Call 2026-00-10\n',
      );

      await nudger.check();

      expect(sentTexts()).toEqual([]);
    });

    it('alerts on each of two identical items', async () => {
      stubGoogle();
      await writeFile(
        todoFile,
        '- [ ] Water plants 2026-11-01\n- [ ] Water plants 2026-11-01\n',
      );

      await nudger.check();

      expect(sentTexts()).toEqual([
        'Overdue todo: Water plants 2026-11-01',
        'Overdue todo: Water plants 2026-11-01',
      ]);
    });

    it('alerts on it apart from a Google Task with the same title', async () => {
      stubGoogle({
        tasks: [googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' })],
      });
      await writeFile(todoFile, '- [ ] Pay rent 2026-11-01\n');

      await nudger.check();
      await nudger.check();

      expect(sentTexts()).toEqual([
        'Overdue task: Pay rent (due 1 Nov)',
        'Overdue todo: Pay rent 2026-11-01',
      ]);
    });
  });

  it('still alerts from the other sources when Google Calendar is unavailable', async () => {
    stubGoogle({
      calendarStatus: 503,
      tasks: [googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' })],
    });
    await writeFile(todoFile, '- [ ] Renew passport 2026-10-30\n');

    await nudger.check();

    expect(sentTexts()).toEqual([
      'Overdue task: Pay rent (due 1 Nov)',
      'Overdue todo: Renew passport 2026-10-30',
    ]);
  });

  it('sends the remaining alerts when one fails to send, retrying it next check', async () => {
    stubGoogle({
      tasks: [
        googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' }),
        googleTask(2, 'Call Asha', { due: '2026-11-01T00:00:00.000Z' }),
      ],
    });
    callApi.mockRejectedValueOnce(new Error('Telegram down'));
    await nudger.check();

    await nudger.check();

    expect(sentTexts()).toEqual([
      'Overdue task: Pay rent (due 1 Nov)',
      'Overdue task: Call Asha (due 1 Nov)',
      'Overdue task: Pay rent (due 1 Nov)',
    ]);
  });

  describe('across restarts', () => {
    it('does not alert again on what it already alerted on', async () => {
      stubGoogle({
        events: [calendarEvent('e1', 'Standup', minutesFromNow(14))],
        tasks: [googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' })],
      });
      await nudger.check();
      await restart();

      await nudger.check();

      expect(sentTexts()).toEqual([
        'Meeting in 14 min: Standup at 10:14',
        'Overdue task: Pay rent (due 1 Nov)',
      ]);
    });

    it('alerts again on an overdue task after midnight', async () => {
      stubGoogle({
        tasks: [googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' })],
      });
      await nudger.check();
      await restart();
      // 00:01 IST the next day.
      vi.setSystemTime(new Date('2026-11-02T18:31:00Z'));

      await nudger.check();

      expect(sentTexts()).toEqual([
        'Overdue task: Pay rent (due 1 Nov)',
        'Overdue task: Pay rent (due 1 Nov)',
      ]);
    });

    it('starts afresh when its record is unreadable', async () => {
      stubGoogle({
        tasks: [googleTask(1, 'Pay rent', { due: '2026-11-01T00:00:00.000Z' })],
      });
      await mkdir(dirname(stateFile), { recursive: true });
      await writeFile(stateFile, 'not json');
      await restart();

      await nudger.check();

      expect(sentTexts()).toEqual(['Overdue task: Pay rent (due 1 Nov)']);
    });
  });

  it('still alerts from the other sources when the todo file is missing', async () => {
    stubGoogle({
      events: [calendarEvent('e1', 'Standup', minutesFromNow(14))],
    });
    await rm(todoFile);

    await nudger.check();

    expect(sentTexts()).toEqual(['Meeting in 14 min: Standup at 10:14']);
  });
});
