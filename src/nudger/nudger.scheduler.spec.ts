import { Logger, type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { Telegraf } from 'telegraf';
import { NudgerModule } from './nudger.module.js';
import { NudgerService } from './nudger.service.js';

const MINUTE = 60_000;
// 10:00:30 IST on Monday 2 November 2026: 30 seconds past a minute mark.
const NOW = new Date('2026-11-02T04:30:30Z');

describe('NudgerScheduler', () => {
  let app: INestApplication | undefined;
  let check: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    check = vi
      .spyOn(NudgerService.prototype, 'check')
      .mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await app?.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function start(env: Record<string, unknown> = {}) {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              TELEGRAM_BOT_TOKEN: '123456:test-token',
              TELEGRAM_CHAT_ID: '42',
              TZ: 'Asia/Kolkata',
              NUDGER_INTERVAL_MINUTES: 5,
              ...env,
            }),
          ],
        }),
        ScheduleModule.forRoot(),
        NudgerModule,
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  }

  it('checks on startup, then on the clock every NUDGER_INTERVAL_MINUTES', async () => {
    await start({ NUDGER_INTERVAL_MINUTES: 2 });
    expect(check).toHaveBeenCalledTimes(1);

    // 10:02:00, the next mark.
    await vi.advanceTimersByTimeAsync(1.5 * MINUTE - 1);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('keeps checking after a check fails', async () => {
    check.mockRejectedValueOnce(new Error('boom'));
    await start();

    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    expect(check).toHaveBeenCalledTimes(2);
  });

  it('skips a tick while the previous check is still running', async () => {
    let finish!: () => void;
    check.mockReturnValueOnce(new Promise<void>((r) => (finish = r)));
    await start();

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(check).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('stops checking once the app shuts down', async () => {
    await start();
    await app?.close();
    app = undefined;
    check.mockClear();

    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    expect(check).not.toHaveBeenCalled();
  });
});
