import { Module } from '@nestjs/common';
import { TasksModule } from '../tasks/tasks.module.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { NudgerScheduler } from './nudger.scheduler.js';
import { NudgerService } from './nudger.service.js';

@Module({
  imports: [TelegramModule, TasksModule],
  providers: [NudgerService, NudgerScheduler],
})
export class NudgerModule {}
