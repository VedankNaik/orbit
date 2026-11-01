import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../config/env.validation.js';

/** Provides the Anthropic client, keyed with ANTHROPIC_API_KEY. */
@Module({
  providers: [
    {
      provide: Anthropic,
      useFactory: (config: ConfigService<Env, true>) =>
        new Anthropic({
          apiKey: config.get('ANTHROPIC_API_KEY', { infer: true }),
        }),
      inject: [ConfigService],
    },
  ],
  exports: [Anthropic],
})
export class AnthropicModule {}
