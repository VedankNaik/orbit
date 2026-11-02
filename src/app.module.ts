import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { validateEnv } from './config/env.validation.js';
import { HealthModule } from './health/health.module.js';
import { TelegramModule } from './telegram/telegram.module.js';
import { BriefingModule } from './briefing/briefing.module.js';
import { RagModule } from './rag/rag.module.js';
import { EmailModule } from './email/email.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { NudgerModule } from './nudger/nudger.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ScheduleModule.forRoot(),
    HealthModule,
    TelegramModule,
    BriefingModule,
    RagModule,
    EmailModule,
    TasksModule,
    NudgerModule,
  ],
})
export class AppModule {}
