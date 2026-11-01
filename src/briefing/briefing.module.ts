import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../config/env.validation.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { BriefingController } from './briefing.controller.js';
import { BriefingService } from './briefing.service.js';

@Module({
  imports: [TelegramModule],
  controllers: [BriefingController],
  providers: [
    {
      provide: Anthropic,
      useFactory: (config: ConfigService<Env, true>) =>
        new Anthropic({
          apiKey: config.get('ANTHROPIC_API_KEY', { infer: true }),
        }),
      inject: [ConfigService],
    },
    BriefingService,
  ],
})
export class BriefingModule implements OnModuleInit {
  constructor(
    private readonly telegram: TelegramService,
    private readonly briefing: BriefingService,
  ) {}

  onModuleInit(): void {
    this.telegram.command('briefing', () => this.briefing.run());
  }
}
