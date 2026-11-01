import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
} from '@nestjs/common';
import type { RagAnswer } from './answer.service.js';
import { RagService, type IngestResult } from './rag.service.js';

@Controller('rag')
export class RagController {
  constructor(private readonly rag: RagService) {}

  /** n8n's Ingest Trigger calls this to re-index the notes. */
  @Post('ingest')
  @HttpCode(200)
  ingest(): Promise<IngestResult> {
    return this.rag.ingest();
  }

  /** Answers a RAG Query from the notes, with the Notes it cites. */
  @Post('query')
  @HttpCode(200)
  async query(@Body('question') question: unknown): Promise<RagAnswer> {
    if (typeof question !== 'string' || !question.trim()) {
      throw new BadRequestException('question must be a non-empty string');
    }
    return this.rag.query(question);
  }
}
