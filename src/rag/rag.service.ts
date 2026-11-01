import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChromaClient } from 'chromadb';
import type { Env } from '../config/env.validation.js';
import { chunkMarkdown } from './chunk-markdown.js';
import { VoyageService } from './voyage.service.js';

/** What an Ingest found in NOTES_DIR and changed in Chroma. */
export interface IngestResult {
  files: number;
  chunks: number;
  added: number;
  removed: number;
}

interface Chunk {
  id: string;
  source: string;
  text: string;
}

const COLLECTION = 'notes';
// Caps on one Voyage request, well inside its limits of 1,000 inputs and
// 320K tokens: even dense code at 2 characters a token stays under 100K.
const EMBED_BATCH_SIZE = 128;
const EMBED_BATCH_CHARS = 200_000;

@Injectable()
export class RagService {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly chroma: ChromaClient,
    private readonly voyage: VoyageService,
  ) {}

  /**
   * Syncs Chroma with the markdown notes in NOTES_DIR: embeds and stores new
   * or edited chunks, and deletes chunks that no longer exist. Idempotent.
   */
  async ingest(): Promise<IngestResult> {
    const notesDir = this.config.get('NOTES_DIR', { infer: true });
    const sources = await markdownFiles(notesDir);
    // An empty or unmounted NOTES_DIR would otherwise delete every chunk.
    if (!sources.length) {
      throw new Error(`No .md files in NOTES_DIR (${notesDir})`);
    }
    // Keyed by id: a chunk repeated within a note is stored once.
    const byId = new Map<string, Chunk>();
    for (const source of sources) {
      const markdown = await readFile(join(notesDir, source), 'utf8');
      for (const text of chunkMarkdown(markdown)) {
        const id = chunkId(source, text);
        byId.set(id, { id, source, text });
      }
    }
    const chunks = [...byId.values()];

    const collection = await this.chroma.getOrCreateCollection({
      name: COLLECTION,
      // Only applies on creation: a collection's distance can't change later.
      configuration: { hnsw: { space: 'cosine' } },
      // Orbit supplies Voyage embeddings itself.
      embeddingFunction: null,
    });
    const stored = new Set((await collection.get({ include: [] })).ids);
    // Ids are content hashes, so a stored id means that exact chunk is
    // already embedded: only new or edited chunks cost a Voyage call.
    const newChunks = chunks.filter((c) => !stored.has(c.id));
    // Stored batch by batch, so a failed Ingest keeps its progress and a
    // re-run embeds only what is still missing.
    for (const batch of embedBatches(newChunks)) {
      const embeddings = await this.voyage.embed(
        batch.map((c) => c.text),
        'document',
      );
      await collection.upsert({
        ids: batch.map((c) => c.id),
        embeddings,
        metadatas: batch.map((c) => ({ source: c.source })),
        documents: batch.map((c) => c.text),
      });
    }

    // Chunks of edited or deleted notes no longer exist in NOTES_DIR.
    const staleIds = [...stored].filter((id) => !byId.has(id));
    if (staleIds.length) await collection.delete({ ids: staleIds });

    return {
      files: sources.length,
      chunks: chunks.length,
      added: newChunks.length,
      removed: staleIds.length,
    };
  }
}

/**
 * Groups chunks in order into batches within EMBED_BATCH_SIZE and
 * EMBED_BATCH_CHARS. A chunk over EMBED_BATCH_CHARS goes in a batch alone.
 */
function embedBatches(chunks: Chunk[]): Chunk[][] {
  const batches: Chunk[][] = [];
  let batch: Chunk[] = [];
  let chars = 0;
  for (const chunk of chunks) {
    if (
      batch.length &&
      (batch.length === EMBED_BATCH_SIZE ||
        chars + chunk.text.length > EMBED_BATCH_CHARS)
    ) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(chunk);
    chars += chunk.text.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** Paths of the .md files under `dir`, relative to it with "/" separators. */
async function markdownFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}

/** Content-derived, so an unchanged chunk keeps its id across Ingests. */
function chunkId(source: string, text: string): string {
  return createHash('sha256').update(`${source}\n${text}`).digest('hex');
}
