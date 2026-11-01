import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ChromaClient } from 'chromadb';
import { FakeChroma } from '../../test/fakes/fake-chroma.js';
import { RagModule } from './rag.module.js';

/** Stubs global fetch so Voyage embeds every input. */
function stubVoyage() {
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: string | URL, init?: RequestInit) => {
      const { input } = JSON.parse(init?.body as string) as { input: string[] };
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: input.map((_, index) => ({ embedding: [0.1, 0.2], index })),
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }),
  );
}

describe('RagModule', () => {
  let app: INestApplication;
  let notesDir: string;

  beforeEach(async () => {
    notesDir = await mkdtemp(join(tmpdir(), 'orbit-notes-'));
    await writeFile(join(notesDir, 'ideas.md'), '# Ideas\nBuild Orbit.');
    stubVoyage();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              CHROMA_URL: 'http://localhost:8000',
              NOTES_DIR: notesDir,
              VOYAGE_API_KEY: 'voyage-key',
            }),
          ],
        }),
        RagModule,
      ],
    })
      .overrideProvider(ChromaClient)
      .useValue(new FakeChroma().asClient())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllGlobals();
    await rm(notesDir, { recursive: true, force: true });
  });

  describe('POST /rag/ingest', () => {
    it('ingests NOTES_DIR and reports what changed', async () => {
      await request(app.getHttpServer())
        .post('/rag/ingest')
        .expect(200)
        .expect({ files: 1, chunks: 1, added: 1, removed: 0 });
    });
  });
});
