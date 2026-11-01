import { Injectable } from '@nestjs/common';
import { TelegramService } from '../telegram/telegram.service.js';

@Injectable()
export class BriefingService {
  constructor(private readonly telegram: TelegramService) {}

  // Stub until #9 builds the real Briefing.
  async run(): Promise<string> {
    const message = 'briefing coming soon';
    await this.telegram.send(message);
    return message;
  }
}
