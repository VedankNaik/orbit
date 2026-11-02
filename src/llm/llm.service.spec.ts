import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { chatReply, chatRequests, rateLimited } from '../../test/fakes/groq.js';
import { json } from '../../test/fakes/http.js';
import { LlmModule } from './llm.module.js';
import { LlmService, UnfinishedOutputError } from './llm.service.js';

const ANSWER_SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};

async function createLlm(): Promise<LlmService> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => ({ GROQ_API_KEY: 'groq-key' })],
      }),
      LlmModule,
    ],
  }).compile();
  return moduleRef.get(LlmService);
}

describe('LlmService', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  /** Answers each request with the next reply, repeating the last one. */
  function stubReplies(...replies: (() => Response)[]) {
    fetchMock = vi.fn(() =>
      Promise.resolve((replies.length > 1 ? replies.shift()! : replies[0])()),
    );
    vi.stubGlobal('fetch', fetchMock);
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('text() sends the system and user prompts and returns the reply', async () => {
    stubReplies(() => chatReply('  Good morning.  '));
    const llm = await createLlm();

    await expect(
      llm.text({ system: 'Be brief.', user: 'Hi', maxTokens: 512 }, 'greeting'),
    ).resolves.toBe('Good morning.');

    const [request] = chatRequests(fetchMock);
    expect(request.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://api.groq.com/openai/v1/chat/completions'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer groq-key' }),
      }),
    );
  });

  it('json() constrains the reply to the schema and parses it', async () => {
    stubReplies(() => chatReply('{"answer":"42"}'));
    const llm = await createLlm();

    await expect(
      llm.json<{ answer: string }>(
        { system: 'Answer.', user: 'Meaning?', maxTokens: 512 },
        { name: 'answer', schema: ANSWER_SCHEMA },
      ),
    ).resolves.toEqual({ answer: '42' });

    expect(chatRequests(fetchMock)[0].response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'answer', strict: true, schema: ANSWER_SCHEMA },
    });
  });

  it('throws UnfinishedOutputError when the reply is cut off', async () => {
    stubReplies(() => chatReply('Good mor', 'length'));
    const llm = await createLlm();

    const reply = llm.text(
      { system: '', user: 'Hi', maxTokens: 8 },
      'greeting',
    );

    await expect(reply).rejects.toThrow(UnfinishedOutputError);
    await expect(reply).rejects.toThrow(
      /no greeting \(finish_reason: length\)/,
    );
  });

  it('throws UnfinishedOutputError when the reply is empty', async () => {
    stubReplies(() => chatReply(''));
    const llm = await createLlm();

    await expect(
      llm.text({ system: '', user: 'Hi', maxTokens: 512 }, 'greeting'),
    ).rejects.toThrow(UnfinishedOutputError);
  });

  it.each([
    [
      'Groq rejects the reply as not matching the schema',
      () =>
        json(
          {
            error: {
              message: 'Generated JSON does not match the expected schema.',
              code: 'json_validate_failed',
            },
          },
          400,
        ),
    ],
    ['the reply is not JSON', () => chatReply('Sure! Here it is:')],
  ])('json() throws UnfinishedOutputError when %s', async (_, reply) => {
    stubReplies(reply);
    const llm = await createLlm();

    await expect(
      llm.json(
        { system: '', user: 'Meaning?', maxTokens: 512 },
        { name: 'answer', schema: ANSWER_SCHEMA },
      ),
    ).rejects.toThrow(UnfinishedOutputError);
  });

  it.each([
    ['a server error', () => Promise.resolve(json({ error: {} }, 503))],
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
  ])('retries after %s', async (_, failure) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fetchMock = vi
      .fn()
      .mockImplementationOnce(failure)
      .mockResolvedValue(chatReply('Hello.'));
    vi.stubGlobal('fetch', fetchMock);
    const llm = await createLlm();

    const reply = llm.text({ system: '', user: 'Hi', maxTokens: 512 }, 'reply');
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(reply).resolves.toBe('Hello.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails at once when Groq asks for a long wait, as when the daily limit is spent', async () => {
    stubReplies(() => rateLimited(3_600));
    const llm = await createLlm();

    await expect(
      llm.text({ system: '', user: 'Hi', maxTokens: 512 }, 'reply'),
    ).rejects.toThrow('429');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits as long as Groq asks and retries when rate limited', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stubReplies(
      () => rateLimited(7),
      () => chatReply('Hello.'),
    );
    const llm = await createLlm();

    const reply = llm.text({ system: '', user: 'Hi', maxTokens: 512 }, 'reply');
    await vi.advanceTimersByTimeAsync(6_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(reply).resolves.toBe('Hello.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up once still rate limited after several retries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stubReplies(() => rateLimited(1));
    const llm = await createLlm();

    const reply = llm.text({ system: '', user: 'Hi', maxTokens: 512 }, 'reply');
    const failed = expect(reply).rejects.toThrow('429');
    await vi.advanceTimersByTimeAsync(60_000);

    await failed;
  });

  it('sends one request at a time, so parallel callers share the rate limit', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    fetchMock = vi.fn(async () => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await Promise.resolve();
      inFlight--;
      return chatReply('ok');
    });
    vi.stubGlobal('fetch', fetchMock);
    const llm = await createLlm();

    await Promise.all(
      [1, 2, 3].map((n) =>
        llm.text({ system: '', user: `Hi ${n}`, maxTokens: 512 }, 'reply'),
      ),
    );

    expect(maxInFlight).toBe(1);
  });
});
