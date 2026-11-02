import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { getJson } from '../http/get-json.js';

interface TranscriptionResponse {
  text: string;
}

// Groq's fastest Whisper; plain whisper-large-v3 is a little more accurate.
const TRANSCRIPTION_MODEL = 'whisper-large-v3-turbo';
// Long voice notes take a while to transcribe; a hung request would
// otherwise leave the user waiting forever.
const TRANSCRIBE_TIMEOUT_MS = 60_000;

/** Turns speech into text with Whisper, hosted by Groq. */
@Injectable()
export class WhisperService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /**
   * Transcribes `audio`, whose name's extension tells Whisper its format.
   * Returns the trimmed text, empty if no speech was heard.
   */
  async transcribe(audio: File): Promise<string> {
    const form = new FormData();
    form.append('file', audio);
    form.append('model', TRANSCRIPTION_MODEL);
    const { text } = await getJson<TranscriptionResponse>(
      new URL('https://api.groq.com/openai/v1/audio/transcriptions'),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.get('GROQ_API_KEY', { infer: true })}`,
        },
        body: form,
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      },
    );
    return text.trim();
  }
}
