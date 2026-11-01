import { Module } from '@nestjs/common';
import { AnthropicModule } from '../anthropic/anthropic.module.js';
import { EmailService } from './email.service.js';
import { GmailService } from './gmail.service.js';

@Module({
  imports: [AnthropicModule],
  providers: [GmailService, EmailService],
  exports: [EmailService],
})
export class EmailModule {}
