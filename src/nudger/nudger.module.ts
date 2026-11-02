import { Logger, Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Env } from '../config/env.validation.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { NudgerService } from './nudger.service.js';

@Module({
  imports: [TelegramModule, TasksModule],
  providers: [NudgerService],
})
export class NudgerModule implements OnModuleInit {
  private readonly logger = new Logger(NudgerModule.name);
  /** Whether a check is under way, so a slow one isn't overlapped. */
  private checking = false;

  constructor(
    private readonly nudger: NudgerService,
    private readonly config: ConfigService<Env, true>,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  /**
   * Checks every NUDGER_INTERVAL_MINUTES. The registry clears the interval
   * on shutdown.
   */
  onModuleInit(): void {
    const minutes = this.config.get('NUDGER_INTERVAL_MINUTES', { infer: true });
    this.scheduler.addInterval(
      'nudger',
      setInterval(() => void this.tick(), minutes * 60_000),
    );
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
