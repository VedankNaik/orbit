import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';

/** `path` on Groq's OpenAI-compatible API, e.g. "chat/completions". */
export function groqUrl(path: string): URL {
  return new URL(path, 'https://api.groq.com/openai/v1/');
}

/** Authenticates a Groq request with GROQ_API_KEY. */
export function groqAuth(config: ConfigService<Env, true>): {
  Authorization: string;
} {
  return {
    Authorization: `Bearer ${config.get('GROQ_API_KEY', { infer: true })}`,
  };
}
