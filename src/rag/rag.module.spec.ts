import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { Logger, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ChromaClient } from 'chromadb';
import { Telegraf, Telegram } from 'telegraf';
import type { Update } from 'telegraf/types';
import { FakeChroma } from '../../test/fakes/fake-chroma.js';
import { RagModule } from './rag.module.js';

const answer = 'You are building Orbit.';

/** Stubs global fetch so Voyage embeds every input and Claude answers. */
function stubApis() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL, init?: RequestInit) => {
      if (new URL(input).host === 'api.anthropic.com') {
        return Promise.resolve(
          json({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-haiku-5-5',
            content: [
              {
                type: 'text',
                text: JSON.stringify({ answer, sources: ['ideas.md'] }),
              },
            ],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 50 },
          }),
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

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}

function commandUpdate(chatId: number, text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: chatId, type: 'private', first_name: 'User' },
      from: { id: chatId, is_bot: false, first_name: 'User' },
      text,
      entities: [
        { type: 'bot_command', offset: 0, length: text.split(' ')[0].length },
      ],
    },
  };
}

describe('RagModule', () => {
  let app: INestApplication;
  let notesDir: string;
  let callApi: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    callApi = vi
      .spyOn(Telegram.prototype, 'callApi')
      .mockResolvedValue({} as never);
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
    it('answers the question, citing its notes', async () => {
      await request(app.getHttpServer()).post('/rag/ingest').expect(200);

      await request(app.getHttpServer())
        .post('/rag/query')
        .send({ question: 'What am I building?' })
        .expect(200)
        .expect({ answer: `${answer}\n\nSources: ideas.md` });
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
      bot.botInfo = {
        id: 1,
        is_bot: true,
        first_name: 'Orbit',
        username: 'orbit_bot',
        can_join_groups: false,
        can_read_all_group_messages: false,
        supports_inline_queries: false,
      };
    });

    it('sends the answer to the configured chat', async () => {
      await bot.handleUpdate(commandUpdate(42, '/ask What am I building?'));

      expect(callApi).toHaveBeenCalledWith(
        'sendMessage',
        expect.objectContaining({
          chat_id: '42',
          text: `${answer}\n\nSources: ideas.md`,
        }),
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
});
