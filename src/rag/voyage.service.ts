import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { getJson } from '../http/get-json.js';

/** Voyage tunes each vector for its role: a stored document or a search query. */
export type VoyageInputType = 'document' | 'query';

interface EmbeddingsResponse {
  data: { embedding: number[]; index: number }[];
}

// Voyage's balanced model; Anthropic has no embeddings API of its own.
const EMBEDDING_MODEL = 'voyage-4';
const EMBED_TIMEOUT_MS = 30_000;

/** Turns text into embeddings with Voyage AI. */
@Injectable()
export class VoyageService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  async embed(
    texts: string[],
    inputType: VoyageInputType,
  ): Promise<number[][]> {
    const { data } = await getJson<EmbeddingsResponse>(
      new URL('https://api.voyageai.com/v1/embeddings'),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.get('VOYAGE_API_KEY', { infer: true })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          input: texts,
          model: EMBEDDING_MODEL,
          input_type: inputType,
        }),
        // A hung request would otherwise stall the Ingest indefinitely.
        signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
      },
    );
    return data
      .sort((a, b) => a.index - b.index)
      .map(({ embedding }) => embedding);
  }
}
