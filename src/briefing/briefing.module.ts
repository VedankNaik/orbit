import { Module, OnModuleInit } from '@nestjs/common';
import { TelegramModule } from '../telegram/telegram.module.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { BriefingService } from './briefing.service.js';

@Module({
  imports: [TelegramModule],
  providers: [BriefingService],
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
