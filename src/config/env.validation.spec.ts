import { validateEnv } from './env.validation.js';

const validEnv = {
  PORT: '3000',
  CHROMA_URL: 'http://chroma:8000',
};

describe('validateEnv', () => {
  it('accepts a complete env and coerces PORT to a number', () => {
    expect(validateEnv(validEnv)).toMatchObject({
      PORT: 3000,
      CHROMA_URL: 'http://chroma:8000',
    });
  });

  it.each(['PORT', 'CHROMA_URL'])('rejects env missing %s', (key) => {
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
});
