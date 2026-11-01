import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Telegraf } from 'telegraf';
import type { Env } from '../config/env.validation.js';
import { TelegramService } from './telegram.service.js';

@Module({
  providers: [
    {
      provide: Telegraf,
      useFactory: (config: ConfigService<Env, true>) =>
        new Telegraf(config.get('TELEGRAM_BOT_TOKEN', { infer: true })),
      inject: [ConfigService],
    },
    TelegramService,
  ],
  exports: [TelegramService],
})
export class TelegramModule {}
