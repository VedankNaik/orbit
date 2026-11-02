import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Env } from '../config/env.validation.js';
import { NudgerService } from './nudger.service.js';

// The interval's name in the SchedulerRegistry.
const INTERVAL_NAME = 'nudger';

/** Runs the Nudger's check on startup and every NUDGER_INTERVAL_MINUTES. */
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
   * Checks now, so a restart doesn't delay alerts, then on every interval.
   * The registry clears the interval on shutdown.
   */
  onApplicationBootstrap(): void {
    const minutes = this.config.get('NUDGER_INTERVAL_MINUTES', { infer: true });
    this.scheduler.addInterval(
      INTERVAL_NAME,
      setInterval(() => void this.tick(), minutes * 60_000),
    );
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
