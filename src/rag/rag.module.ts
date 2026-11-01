import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChromaClient } from 'chromadb';
import type { Env } from '../config/env.validation.js';
import { RagController } from './rag.controller.js';
import { RagService } from './rag.service.js';
import { VoyageService } from './voyage.service.js';

@Module({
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
    RagService,
  ],
})
export class RagModule {}
