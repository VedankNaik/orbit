import { validateEnv } from './env.validation.js';

const validEnv = {
  PORT: '3000',
  CHROMA_URL: 'http://chroma:8000',
  TELEGRAM_BOT_TOKEN: '123456:test-token',
  TELEGRAM_CHAT_ID: '42',
  ANTHROPIC_API_KEY: 'anthropic-key',
  TZ: 'Asia/Kolkata',
  OPENWEATHER_API_KEY: 'weather-key',
  WEATHER_CITY: 'Pune',
  NEWSAPI_KEY: 'news-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
  NOTES_DIR: '/notes',
  VOYAGE_API_KEY: 'voyage-key',
  OPENAI_API_KEY: 'openai-key',
  TODO_FILE: '/todo.md',
};

describe('validateEnv', () => {
  it('accepts a complete env and coerces PORT to a number', () => {
    expect(validateEnv(validEnv)).toMatchObject({
      PORT: 3000,
      CHROMA_URL: 'http://chroma:8000',
      TELEGRAM_BOT_TOKEN: '123456:test-token',
      TELEGRAM_CHAT_ID: '42',
    });
  });

  it.each(Object.keys(validEnv))('rejects env missing %s', (key) => {
    const env: Record<string, unknown> = { ...validEnv };
    delete env[key];
    expect(() => validateEnv(env)).toThrow(key);
  });

  it('rejects a non-numeric PORT', () => {
    expect(() => validateEnv({ ...validEnv, PORT: 'abc' })).toThrow('PORT');
  });

  it('rejects a CHROMA_URL that is not a URL', () => {
    expect(() => validateEnv({ ...validEnv, CHROMA_URL: 'not a url' })).toThrow(
      'CHROMA_URL',
    );
  });

  it('rejects a TELEGRAM_CHAT_ID that is not a numeric chat id', () => {
    expect(() =>
      validateEnv({ ...validEnv, TELEGRAM_CHAT_ID: '@my_channel' }),
    ).toThrow('TELEGRAM_CHAT_ID');
  });

  it('accepts a negative (group) TELEGRAM_CHAT_ID', () => {
    expect(
      validateEnv({ ...validEnv, TELEGRAM_CHAT_ID: '-1001234567890' }),
    ).toMatchObject({ TELEGRAM_CHAT_ID: '-1001234567890' });
  });

  it('rejects a TZ that is not an IANA timezone', () => {
    expect(() => validateEnv({ ...validEnv, TZ: 'Mars/Olympus' })).toThrow(
      'TZ',
    );
  });

  it('defaults NUDGER_INTERVAL_MINUTES to 5', () => {
    expect(validateEnv(validEnv)).toMatchObject({ NUDGER_INTERVAL_MINUTES: 5 });
  });

  it('coerces NUDGER_INTERVAL_MINUTES to a number', () => {
    expect(
      validateEnv({ ...validEnv, NUDGER_INTERVAL_MINUTES: '2' }),
    ).toMatchObject({ NUDGER_INTERVAL_MINUTES: 2 });
  });

  it('defaults NUDGER_STATE_FILE to data/nudger.json', () => {
    expect(validateEnv(validEnv)).toMatchObject({
      NUDGER_STATE_FILE: 'data/nudger.json',
    });
  });

  it.each(['0', '-1', '1.5', '16', 'abc'])(
    'rejects a NUDGER_INTERVAL_MINUTES of %s',
    (value) => {
      expect(() =>
        validateEnv({ ...validEnv, NUDGER_INTERVAL_MINUTES: value }),
      ).toThrow('NUDGER_INTERVAL_MINUTES');
    },
  );
});
