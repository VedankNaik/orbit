import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChromaClient } from 'chromadb';
import { AnthropicModule } from '../anthropic/anthropic.module.js';
import type { Env } from '../config/env.validation.js';
import { TelegramModule } from '../telegram/telegram.module.js';
import { TelegramService } from '../telegram/telegram.service.js';
import {
  AnswerService,
  withSources,
  type RagAnswer,
} from './answer.service.js';
import { RagController } from './rag.controller.js';
import { RagService } from './rag.service.js';
import { VoyageService } from './voyage.service.js';
import { WhisperService } from './whisper.service.js';

@Module({
  imports: [AnthropicModule, TelegramModule],
  controllers: [RagController],
  providers: [
    {
      provide: ChromaClient,
      useFactory: (config: ConfigService<Env, true>) => {
        const url = new URL(config.get('CHROMA_URL', { infer: true }));
        const ssl = url.protocol === 'https:';
        return new ChromaClient({
          host: url.hostname,
          port: url.port ? Number(url.port) : ssl ? 443 : 80,
          ssl,
        });
      },
      inject: [ConfigService],
    },
    VoyageService,
    WhisperService,
    AnswerService,
    RagService,
  ],
})
export class RagModule implements OnModuleInit {
  constructor(
    private readonly telegram: TelegramService,
    private readonly rag: RagService,
    private readonly whisper: WhisperService,
  ) {}

  onModuleInit(): void {
    this.telegram.command('ask', async (question) => {
      if (!question) return this.telegram.send('Usage: /ask <question>');
      await this.ask(question);
    });
    // A Voice Note is a spoken /ask.
    this.telegram.voice(async (audio) => {
      let question: string;
      try {
        question = await this.whisper.transcribe(audio);
      } catch (err) {
        // Reply so the user isn't left waiting; rethrown to be logged.
        await this.telegram.send(
          "Sorry, I couldn't make out that voice note. Try again later.",
        );
        throw err;
      }
      if (!question) {
        return this.telegram.send(
          "I didn't catch a question in that voice note. Try again.",
        );
      }
      await this.ask(question);
    });
  }

  /** Sends the answer to a RAG Query, or an apology if it fails. */
  private async ask(question: string): Promise<void> {
    let answer: RagAnswer;
    try {
      answer = await this.rag.query(question);
    } catch (err) {
      // Reply so the user isn't left waiting; rethrown to be logged.
      await this.telegram.send(
        "Sorry, I couldn't answer that. Try again later.",
      );
      throw err;
    }
    await this.telegram.send(withSources(answer));
  }
}
