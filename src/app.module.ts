import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { validateEnv } from './config/env.validation.js';
import { HealthModule } from './health/health.module.js';
import { TelegramModule } from './telegram/telegram.module.js';
import { BriefingModule } from './briefing/briefing.module.js';
import { RagModule } from './rag/rag.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ScheduleModule.forRoot(),
    HealthModule,
    TelegramModule,
    BriefingModule,
    RagModule,
  ],
})
export class AppModule {}
