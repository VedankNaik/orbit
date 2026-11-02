import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import type { Env } from '../config/env.validation.js';
import { NudgerService } from './nudger.service.js';

// The cron job's name in the SchedulerRegistry.
const JOB_NAME = 'nudger';

/**
 * Runs the Nudger's check on startup and on the clock every
 * NUDGER_INTERVAL_MINUTES (every 5: at :00, :05, :10 and so on).
 */
@Injectable()
export class NudgerScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(NudgerScheduler.name);
  /** Whether a check is under way, so a slow one isn't overlapped. */
  private checking = false;

  constructor(
    private readonly nudger: NudgerService,
    private readonly config: ConfigService<Env, true>,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  /**
   * Checks now, so a restart doesn't delay alerts, then on the cron. An
   * interval that doesn't divide 60 gives a shorter gap at the hour, never a
   * longer one. The registry stops the job on shutdown.
   */
  onApplicationBootstrap(): void {
    const minutes = this.config.get('NUDGER_INTERVAL_MINUTES', { infer: true });
    const job = CronJob.from({
      cronTime: `*/${minutes} * * * *`,
      onTick: () => void this.tick(),
      timeZone: this.config.get('TZ', { infer: true }),
    });
    this.scheduler.addCronJob(JOB_NAME, job);
    job.start();
    void this.tick();
  }

  private async tick(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.nudger.check();
    } catch (err) {
      this.logger.warn(`Nudger check failed: ${String(err)}`);
    } finally {
      this.checking = false;
    }
  }
}
