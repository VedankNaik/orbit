import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { getJson } from '../http/get-json.js';

/** Exchanges the stored OAuth refresh token for a short-lived access token. */
export async function googleAccessToken(
  config: ConfigService<Env, true>,
  signal?: AbortSignal,
): Promise<string> {
  const { access_token } = await getJson<{ access_token: string }>(
    new URL('https://oauth2.googleapis.com/token'),
    {
      method: 'POST',
      body: new URLSearchParams({
        client_id: config.get('GOOGLE_CLIENT_ID', { infer: true }),
        client_secret: config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
        refresh_token: config.get('GOOGLE_REFRESH_TOKEN', { infer: true }),
        grant_type: 'refresh_token',
      }),
      signal,
    },
  );
  return access_token;
}
