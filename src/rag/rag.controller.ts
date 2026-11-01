import { Controller, HttpCode, Post } from '@nestjs/common';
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
}
