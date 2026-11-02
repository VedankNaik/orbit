import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Logger, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ChromaClient } from 'chromadb';
import { Telegraf, Telegram } from 'telegraf';
import { claudeMessage } from '../../test/fakes/claude.js';
import { FakeChroma } from '../../test/fakes/fake-chroma.js';
import { json } from '../../test/fakes/http.js';
import {
  callsTo as telegramCalls,
  commandUpdate,
  fakeBotInfo,
  voiceUpdate,
} from '../../test/fakes/telegram.js';
import { RagModule } from './rag.module.js';

const answer = 'You are building Orbit.';
const voiceAudio = 'ogg-audio-bytes';
const transcript = 'What am I building?';

/**
 * Stubs global fetch so Voyage embeds every input, Claude answers, Telegram
 * serves voice notes and Whisper transcribes them.
 */
function stubApis() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL, init?: RequestInit) => {
      const { host } = new URL(input);
      if (host === 'api.telegram.org') {
        return Promise.resolve(new Response(voiceAudio));
      }
      if (host === 'api.openai.com') {
        return Promise.resolve(json({ text: transcript }));
      }
      if (host === 'api.anthropic.com') {
        return Promise.resolve(
          json(
            claudeMessage(JSON.stringify({ answer, sources: ['ideas.md'] })),
          ),
        );
      }
      const { input: texts } = JSON.parse(init?.body as string) as {
        input: string[];
      };
      return Promise.resolve(
        json({
          data: texts.map((_, index) => ({ embedding: [0.1, 0.2], index })),
        }),
      );
    }),
  );
}

describe('RagModule', () => {
  let app: INestApplication;
  let notesDir: string;
  let callApi: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockImplementation((method: string) =>
        Promise.resolve(
          (method === 'getFile'
            ? { file_id: 'voice-1', file_path: 'voice/file_1.oga' }
            : {}) as never,
        ),
      );
    vi.spyOn(Telegraf.prototype, 'launch').mockResolvedValue();
    vi.spyOn(Telegraf.prototype, 'stop').mockReturnValue();
    notesDir = await mkdtemp(join(tmpdir(), 'orbit-notes-'));
    await writeFile(join(notesDir, 'ideas.md'), '# Ideas\nBuild Orbit.');
    // The Anthropic client captures fetch when constructed, so stub first.
    stubApis();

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
              OPENAI_API_KEY: 'openai-key',
              TELEGRAM_BOT_TOKEN: '123456:test-token',
              TELEGRAM_CHAT_ID: '42',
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
    vi.restoreAllMocks();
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

  describe('POST /rag/query', () => {
    it('answers the question with the notes it cites', async () => {
      await request(app.getHttpServer()).post('/rag/ingest').expect(200);

      await request(app.getHttpServer())
        .post('/rag/query')
        .send({ question: 'What am I building?' })
        .expect(200)
        .expect({ answer, sources: ['ideas.md'] });
    });

    it.each([{}, { question: '' }, { question: '  ' }, { question: 42 }])(
      'rejects %j with 400',
      async (body) => {
        await request(app.getHttpServer())
          .post('/rag/query')
          .send(body)
          .expect(400);
      },
    );

    it('rejects a request with no body with 400', async () => {
      await request(app.getHttpServer()).post('/rag/query').expect(400);
    });
  });

  describe('/ask command', () => {
    let bot: Telegraf;

    beforeEach(async () => {
      await request(app.getHttpServer()).post('/rag/ingest').expect(200);
      bot = app.get(Telegraf);
      fakeBotInfo(bot);
    });

    it('sends the answer to the configured chat', async () => {
      await bot.handleUpdate(commandUpdate(42, '/ask What am I building?'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: `${answer}\n\nSources: ideas.md`,
        }),
        expect.anything(),
      );
    });

    it('explains its usage when sent no question', async () => {
      await bot.handleUpdate(commandUpdate(42, '/ask'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: 'Usage: /ask <question>',
        }),
        expect.anything(),
      );
    });

    it('tells the user when the question could not be answered', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      // Voyage reads fetch per call, so this fails the question's embedding.
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
      );

      await bot.handleUpdate(commandUpdate(42, '/ask What am I building?'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: "Sorry, I couldn't answer that. Try again later.",
        }),
        expect.anything(),
      );
    });

    it('ignores /ask from any other chat', async () => {
      await bot.handleUpdate(commandUpdate(999, '/ask What am I building?'));

      expect(callApi).not.toHaveBeenCalledWith(
        'sendMessage',
        expect.anything(),
      );
    });
  });

  describe('voice notes', () => {
    let bot: Telegraf;

    beforeEach(async () => {
      await request(app.getHttpServer()).post('/rag/ingest').expect(200);
      bot = app.get(Telegraf);
      fakeBotInfo(bot);
    });

    /** The audio file sent to Whisper, if any. */
    function whisperedFile(): File | undefined {
      const call = vi
        .mocked(fetch)
        .mock.calls.find(
          ([input]) => new URL(input as string | URL).host === 'api.openai.com',
        );
      const file = (call?.[1]?.body as FormData | undefined)?.get('file');
      return file instanceof File ? file : undefined;
    }

    /** Answers requests to `host` with `response`, and the rest as before. */
    function stubHost(host: string, response: () => Response) {
      const apis = fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn((input: string | URL, init?: RequestInit) =>
          new URL(input).host === host
            ? Promise.resolve(response())
            : apis(input, init),
        ),
      );
    }

    it('transcribes the voice note and answers it as /ask would', async () => {
      await bot.handleUpdate(voiceUpdate(42, 'voice-1'));

      // Whisper rejects Telegram's .oga extension; it's the same OGG audio.
      expect(whisperedFile()?.name).toBe('voice.ogg');
      await expect(whisperedFile()?.text()).resolves.toBe(voiceAudio);
      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: `${answer}\n\nSources: ideas.md`,
        }),
        expect.anything(),
      );
    });

    it('tells the user when the voice note could not be transcribed', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      stubHost('api.openai.com', () => json({ error: 'overloaded' }, 500));

      await bot.handleUpdate(voiceUpdate(42, 'voice-1'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: "Sorry, I couldn't make out that voice note. Try again later.",
        }),
        expect.anything(),
      );
    });

    it('ignores voice notes from any other chat', async () => {
      await bot.handleUpdate(voiceUpdate(999, 'voice-1'));

      expect(whisperedFile()).toBeUndefined();
      expect(telegramCalls(callApi, 'sendMessage')).toEqual([]);
    });

    it('asks again instead of querying when no speech was heard', async () => {
      stubHost('api.openai.com', () => json({ text: ' ' }));

      await bot.handleUpdate(voiceUpdate(42, 'voice-1'));

      expect(telegramCalls(callApi, 'sendMessage')).toEqual([
        expect.objectContaining({
          chat_id: '42',
          text: "I didn't catch a question in that voice note. Try again.",
        }),
      ]);
    });

    it('tells the user when the voice note could not be downloaded', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      stubHost(
        'api.telegram.org',
        () => new Response('Not Found', { status: 404 }),
      );

      await bot.handleUpdate(voiceUpdate(42, 'voice-1'));

      expect(whisperedFile()).toBeUndefined();
      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: "Sorry, I couldn't get that voice note. Try again later.",
        }),
        expect.anything(),
      );
    });
  });
});
