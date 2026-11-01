import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { ChromaClient, type Collection } from 'chromadb';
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

/** The answer to a RAG Query that no Note answers. */
const NO_NOTES = "I don't have notes on that.";

// Chunks retrieved per RAG Query.
const TOP_K = 5;
// Haiku keeps answering from a few Chunks cheap.
const QUERY_MODEL = 'claude-haiku-5-5';
const QUERY_MAX_TOKENS = 4096;
const QUERY_PROMPT = `You answer the user's questions from their own markdown notes, read on a phone in Telegram.

Answer only from the note excerpts provided; never add facts. Write plain text with no Markdown, and keep it short.

List in sources the note path of every excerpt your answer draws from. If the excerpts don't answer the question, give an empty sources list.`;
const QUERY_FORMAT = jsonSchemaOutputFormat({
  type: 'object',
  properties: {
    answer: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
  },
  required: ['answer', 'sources'],
  additionalProperties: false,
});

@Injectable()
export class RagService {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly chroma: ChromaClient,
    private readonly voyage: VoyageService,
    private readonly anthropic: Anthropic,
  ) {}

  /**
   * Answers a RAG Query from the TOP_K Chunks nearest the question, citing
   * the Notes the answer draws from.
   */
  async query(question: string): Promise<string> {
    const [embedding] = await this.voyage.embed([question], 'query');
    const collection = await this.notesCollection();
    const { documents, metadatas } = await collection.query<{ source: string }>(
      {
        queryEmbeddings: [embedding],
        nResults: TOP_K,
        include: ['documents', 'metadatas'],
      },
    );
    // Ingest stores every Chunk with its document and source.
    const retrieved = documents[0].map((text, i) => ({
      text: text ?? '',
      source: metadatas[0][i]?.source ?? '',
    }));
    if (!retrieved.length) return NO_NOTES;
    const excerpts = retrieved
      .map(
        ({ text, source }) =>
          `<excerpt source="${source}">\n${text}\n</excerpt>`,
      )
      .join('\n');

    const response = await this.anthropic.messages.parse({
      model: QUERY_MODEL,
      max_tokens: QUERY_MAX_TOKENS,
      output_config: { effort: 'low', format: QUERY_FORMAT },
      system: QUERY_PROMPT,
      messages: [
        {
          role: 'user',
          content: `${excerpts}\n<question>\n${question}\n</question>`,
        },
      ],
    });
    // Refusals and truncated replies would deliver a broken answer.
    if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
      throw new Error(
        `Claude returned no answer (stop_reason: ${response.stop_reason})`,
      );
    }
    const { answer, sources } = response.parsed_output;
    // Only a Note Claude was actually given can back the answer.
    const given = new Set(retrieved.map((c) => c.source));
    const cited = [...new Set(sources)].filter((s) => given.has(s));
    if (!cited.length) return NO_NOTES;
    return `${answer}\n\nSources: ${cited.join(', ')}`;
  }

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

    const collection = await this.notesCollection();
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

  private notesCollection(): Promise<Collection> {
    return this.chroma.getOrCreateCollection({
      name: COLLECTION,
      // Only applies on creation: a collection's distance can't change later.
      configuration: { hnsw: { space: 'cosine' } },
      // Orbit supplies Voyage embeddings itself.
      embeddingFunction: null,
    });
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
