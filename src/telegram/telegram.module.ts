import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Telegraf } from 'telegraf';
import type { Env } from '../config/env.validation.js';
import { TelegramService } from './telegram.service.js';

// How long one update's handler may run before Telegraf logs it as timed
// out. Telegraf's 90s default is too short for /emails: Groq's free tier
// paces a Triage of 10 emails to several minutes.
const HANDLER_TIMEOUT_MS = 15 * 60_000;

@Module({
  providers: [
    {
      provide: Telegraf,
      useFactory: (config: ConfigService<Env, true>) =>
        new Telegraf(config.get('TELEGRAM_BOT_TOKEN', { infer: true }), {
          handlerTimeout: HANDLER_TIMEOUT_MS,
        }),
      inject: [ConfigService],
    },
    TelegramService,
  ],
  exports: [TelegramService],
})
export class TelegramModule {}
