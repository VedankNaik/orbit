import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { ChromaClient } from 'chromadb';
import { claudeMessage } from '../../test/fakes/claude.js';
import { FakeChroma } from '../../test/fakes/fake-chroma.js';
import { json } from '../../test/fakes/http.js';
import { RagModule } from './rag.module.js';
import { RagService } from './rag.service.js';

/** Fake vector for a text, so tests can tell which text was embedded. */
function vectorFor(text: string): number[] {
  return [text.length, 1];
}

type Route = (init?: RequestInit) => Response;

/** A Claude Messages API reply whose text is the given RAG answer as JSON. */
function claudeAnswer(
  answer: { answer: string; sources: string[] },
  stopReason = 'end_turn',
): Response {
  return json(claudeMessage(JSON.stringify(answer), stopReason));
}

/**
 * Stubs Voyage's embeddings endpoint, embedding each input as `vectors` maps
 * it or else with vectorFor, and Claude with `claude`. Call before
 * createRag(): the Anthropic client captures fetch when constructed.
 */
function stubApis({
  claude,
  vectors = {},
}: { claude?: Route; vectors?: Record<string, number[]> } = {}) {
  const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.host === 'api.anthropic.com' && claude) {
      return Promise.resolve(claude(init));
    }
    if (url.host !== 'api.voyageai.com') {
      throw new Error(`Unexpected request to ${url.host}`);
    }
    const { input: texts } = JSON.parse(init?.body as string) as {
      input: string[];
    };
    return Promise.resolve(
      json({
        object: 'list',
        data: texts.map((text, index) => ({
          object: 'embedding',
          embedding: vectors[text] ?? vectorFor(text),
          index,
        })),
        model: 'voyage-4',
        usage: { total_tokens: 10 },
      }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Bodies of the requests made to `host`, parsed from JSON. */
function requestsTo(
  fetchMock: ReturnType<typeof stubApis>,
  host: string,
): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([input]) => new URL(input).host === host)
    .map(([, init]) => JSON.parse(init?.body as string));
}

describe('RagService', () => {
  let notesDir: string;
  let chroma: FakeChroma;

  beforeEach(async () => {
    notesDir = await mkdtemp(join(tmpdir(), 'orbit-notes-'));
    chroma = new FakeChroma();
    stubApis();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(notesDir, { recursive: true, force: true });
  });

  async function createRag(): Promise<RagService> {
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
              ANTHROPIC_API_KEY: 'anthropic-key',
              TELEGRAM_BOT_TOKEN: '123456:test-token',
              TELEGRAM_CHAT_ID: '42',
            }),
          ],
        }),
        RagModule,
      ],
    })
      .overrideProvider(ChromaClient)
      .useValue(chroma.asClient())
      .compile();
    return moduleRef.get(RagService);
  }

  async function writeNote(path: string, content: string): Promise<void> {
    await mkdir(join(notesDir, path, '..'), { recursive: true });
    await writeFile(join(notesDir, path), content);
  }

  function storedNotes() {
    const notes = chroma.collections.get('notes');
    if (!notes) throw new Error('notes collection was never created');
    return notes.all();
  }

  describe('ingest()', () => {
    it('stores every chunk of every .md file, embedded, with its source', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.\n\n## Later\nVoice.');
      await writeNote('work/standup.md', 'Shipped the Briefing.');
      await writeNote('todo.txt', 'Not markdown.');
      const rag = await createRag();

      await expect(rag.ingest()).resolves.toEqual({
        files: 2,
        chunks: 3,
        added: 3,
        removed: 0,
      });

      expect(
        storedNotes()
          .map(({ document, metadata, embedding }) => ({
            document,
            metadata,
            embedding,
          }))
          .sort((a, b) => a.document.localeCompare(b.document)),
      ).toEqual([
        {
          document: '# Ideas\nBuild Orbit.',
          metadata: { source: 'ideas.md' },
          embedding: vectorFor('# Ideas\nBuild Orbit.'),
        },
        {
          document: '## Later\nVoice.',
          metadata: { source: 'ideas.md' },
          embedding: vectorFor('## Later\nVoice.'),
        },
        {
          document: 'Shipped the Briefing.',
          metadata: { source: 'work/standup.md' },
          embedding: vectorFor('Shipped the Briefing.'),
        },
      ]);
    });

    it('is idempotent: re-ingesting unchanged notes adds and embeds nothing', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.\n\n## Later\nVoice.');
      const rag = await createRag();
      await rag.ingest();
      const fetchMock = stubApis();

      await expect(rag.ingest()).resolves.toEqual({
        files: 1,
        chunks: 2,
        added: 0,
        removed: 0,
      });

      expect(storedNotes()).toHaveLength(2);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('stores a chunk repeated within a note once', async () => {
      await writeNote('log.md', '## Blockers\nNone.\n\n## Blockers\nNone.');
      const rag = await createRag();

      await expect(rag.ingest()).resolves.toMatchObject({
        chunks: 1,
        added: 1,
      });
      expect(storedNotes()).toHaveLength(1);
    });

    it('replaces chunks of edited notes and drops those of deleted notes', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.\n\n## Later\nVoice.');
      await writeNote('old.md', 'Stale thought.');
      const rag = await createRag();
      await rag.ingest();

      await writeNote('ideas.md', '# Ideas\nBuild Orbit.\n\n## Later\nEmail.');
      await rm(join(notesDir, 'old.md'));

      await expect(rag.ingest()).resolves.toEqual({
        files: 1,
        chunks: 2,
        added: 1,
        removed: 2,
      });
      expect(
        storedNotes()
          .map((n) => n.document)
          .sort(),
      ).toEqual(['# Ideas\nBuild Orbit.', '## Later\nEmail.']);
    });

    it('refuses to wipe the index when NOTES_DIR has no notes', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.');
      const rag = await createRag();
      await rag.ingest();
      await rm(join(notesDir, 'ideas.md'));

      await expect(rag.ingest()).rejects.toThrow(/no \.md files/i);
      expect(storedNotes()).toHaveLength(1);
    });

    it('embeds chunks as Voyage documents, at most 128 per request', async () => {
      for (let i = 0; i < 130; i++) {
        await writeNote(`note-${i}.md`, `Thought ${i}.`);
      }
      const fetchMock = stubApis();
      const rag = await createRag();

      await expect(rag.ingest()).resolves.toMatchObject({ added: 130 });

      const requests = fetchMock.mock.calls.map(([, init]) => ({
        headers: init?.headers,
        body: JSON.parse(init?.body as string) as Record<string, unknown>,
      }));
      expect(requests.map((r) => (r.body.input as string[]).length)).toEqual([
        128, 2,
      ]);
      for (const { headers, body } of requests) {
        expect(headers).toMatchObject({ Authorization: 'Bearer voyage-key' });
        expect(body).toMatchObject({
          model: 'voyage-4',
          input_type: 'document',
        });
      }
      expect(storedNotes()).toHaveLength(130);
    });

    it('splits Voyage requests that would carry too much text', async () => {
      // One unbroken paragraph per note: each is a single oversized chunk.
      for (const name of ['a', 'b', 'c']) {
        await writeNote(`${name}.md`, name.repeat(90_000));
      }
      const fetchMock = stubApis();
      const rag = await createRag();

      await expect(rag.ingest()).resolves.toMatchObject({ added: 3 });

      const batchSizes = fetchMock.mock.calls.map(
        ([, init]) =>
          (JSON.parse(init?.body as string) as { input: string[] }).input
            .length,
      );
      expect(batchSizes).toEqual([2, 1]);
    });
  });

  describe('query()', () => {
    it('answers from the notes and cites the ones it drew from', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.');
      const fetchMock = stubApis({
        claude: () =>
          claudeAnswer({
            answer: 'You are building Orbit.',
            sources: ['ideas.md'],
          }),
      });
      const rag = await createRag();
      await rag.ingest();

      await expect(rag.query('What am I building?')).resolves.toEqual({
        answer: 'You are building Orbit.',
        sources: ['ideas.md'],
      });

      expect(requestsTo(fetchMock, 'api.voyageai.com').at(-1)).toMatchObject({
        input: ['What am I building?'],
        model: 'voyage-4',
        input_type: 'query',
      });
      const [claude] = requestsTo(fetchMock, 'api.anthropic.com');
      expect(claude.model).toBe('claude-haiku-5-5');
      const prompt = JSON.stringify(claude.messages);
      expect(prompt).toContain('What am I building?');
      expect(prompt).toContain('Build Orbit.');
      expect(prompt).toContain('ideas.md');
    });

    it('gives Claude only the 5 chunks nearest the question', async () => {
      // Thought i lies further from the question as i grows.
      const vectors: Record<string, number[]> = { 'Any thoughts?': [1, 0] };
      for (let i = 0; i < 7; i++) {
        await writeNote(`note-${i}.md`, `Thought ${i}.`);
        vectors[`Thought ${i}.`] = [10, i];
      }
      const fetchMock = stubApis({
        vectors,
        claude: () => claudeAnswer({ answer: 'Some.', sources: ['note-0.md'] }),
      });
      const rag = await createRag();
      await rag.ingest();

      await rag.query('Any thoughts?');

      const [claude] = requestsTo(fetchMock, 'api.anthropic.com');
      const prompt = JSON.stringify(claude.messages);
      for (const i of [0, 1, 2, 3, 4]) {
        expect(prompt).toContain(`Thought ${i}.`);
      }
      expect(prompt).not.toContain('Thought 5.');
      expect(prompt).not.toContain('Thought 6.');
    });

    it('says it has no notes on that when nothing has been ingested, without asking Claude', async () => {
      const fetchMock = stubApis({
        claude: () => claudeAnswer({ answer: 'Made up.', sources: [] }),
      });
      const rag = await createRag();

      await expect(rag.query('What am I building?')).resolves.toEqual({
        answer: "I don't have notes on that.",
        sources: [],
      });
      expect(requestsTo(fetchMock, 'api.anthropic.com')).toEqual([]);
    });

    it('gives Claude only chunks close enough to the question', async () => {
      await writeNote('ideas.md', 'Build Orbit.');
      await writeNote('recipes.md', 'Add salt.');
      const fetchMock = stubApis({
        // Cosine distance 0 from the question for Orbit, 1 for the recipe.
        vectors: {
          'What am I building?': [1, 0],
          'Build Orbit.': [1, 0],
          'Add salt.': [0, 1],
        },
        claude: () => claudeAnswer({ answer: 'Orbit.', sources: ['ideas.md'] }),
      });
      const rag = await createRag();
      await rag.ingest();

      await rag.query('What am I building?');

      const [claude] = requestsTo(fetchMock, 'api.anthropic.com');
      const prompt = JSON.stringify(claude.messages);
      expect(prompt).toContain('Build Orbit.');
      expect(prompt).not.toContain('Add salt.');
    });

    it('says it has no notes on that when no chunk is close, without asking Claude', async () => {
      await writeNote('recipes.md', 'Add salt.');
      const fetchMock = stubApis({
        vectors: { 'What am I building?': [1, 0], 'Add salt.': [0, 1] },
        claude: () => claudeAnswer({ answer: 'Made up.', sources: [] }),
      });
      const rag = await createRag();
      await rag.ingest();

      await expect(rag.query('What am I building?')).resolves.toEqual({
        answer: "I don't have notes on that.",
        sources: [],
      });
      expect(requestsTo(fetchMock, 'api.anthropic.com')).toEqual([]);
    });

    it('says it has no notes on that when Claude finds no note answers it', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.');
      stubApis({
        claude: () =>
          claudeAnswer({ answer: 'The notes do not say.', sources: [] }),
      });
      const rag = await createRag();
      await rag.ingest();

      await expect(rag.query('What is my blood type?')).resolves.toEqual({
        answer: "I don't have notes on that.",
        sources: [],
      });
    });

    it('cites each retrieved note once and never a note it was not given', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.\n\n## Later\nVoice.');
      await writeNote('work/standup.md', 'Shipped the Briefing.');
      stubApis({
        claude: () =>
          claudeAnswer({
            answer: 'Orbit, then voice; the Briefing shipped.',
            sources: ['ideas.md', 'secret.md', 'ideas.md', 'work/standup.md'],
          }),
      });
      const rag = await createRag();
      await rag.ingest();

      await expect(rag.query('What am I working on?')).resolves.toEqual({
        answer: 'Orbit, then voice; the Briefing shipped.',
        sources: ['ideas.md', 'work/standup.md'],
      });
    });

    it('says it has no notes on that when Claude cites only notes it was not given', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.');
      stubApis({
        claude: () =>
          claudeAnswer({ answer: 'Made up.', sources: ['secret.md'] }),
      });
      const rag = await createRag();
      await rag.ingest();

      await expect(rag.query('What am I building?')).resolves.toEqual({
        answer: "I don't have notes on that.",
        sources: [],
      });
    });

    it('fails rather than return a cut-off answer', async () => {
      await writeNote('ideas.md', '# Ideas\nBuild Orbit.');
      stubApis({
        claude: () =>
          claudeAnswer(
            { answer: 'You are', sources: ['ideas.md'] },
            'max_tokens',
          ),
      });
      const rag = await createRag();
      await rag.ingest();

      await expect(rag.query('What am I building?')).rejects.toThrow(
        /stop_reason: max_tokens/,
      );
    });
  });
});
