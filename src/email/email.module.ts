import { Module, OnModuleInit } from '@nestjs/common';
import { AnthropicModule } from '../anthropic/anthropic.module.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { TelegramService } from '../telegram/telegram.service.js';
import { APPROVE, DISCARD, EmailService } from './email.service.js';
import { GmailService } from './gmail.service.js';

@Module({
  imports: [AnthropicModule, TelegramModule],
  providers: [GmailService, EmailService],
})
export class EmailModule implements OnModuleInit {
  constructor(
    private readonly telegram: TelegramService,
    private readonly email: EmailService,
  ) {}

  onModuleInit(): void {
    this.telegram.command('emails', async () => {
      try {
        await this.email.review();
      } catch (err) {
        // Reply so the user isn't left waiting; rethrown to be logged.
        await this.telegram.send(
          "Sorry, I couldn't check your email. Try again later.",
        );
        throw err;
      }
    });
    this.telegram.button(APPROVE, (messageId) => this.email.approve(messageId));
    this.telegram.button(DISCARD, (messageId) => this.email.discard(messageId));
  }
}
