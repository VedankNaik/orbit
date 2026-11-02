import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { getJson, HttpError } from '../http/get-json.js';
import { withTimeout } from '../http/with-timeout.js';
import { googleAccessToken } from './access-token.js';

const FETCH_TIMEOUT_MS = 10_000;

/**
 * Google refused the stored credentials: the refresh token is revoked or
 * lacks a scope. Retrying won't help until GOOGLE_REFRESH_TOKEN is fixed.
 */
export class GoogleAccessError extends Error {}

/** An access token for the user, fetched within its own time limit. */
export function googleToken(config: ConfigService<Env, true>): Promise<string> {
  return refusedAs(
    // OAuth answers a revoked or expired refresh token with 400 invalid_grant.
    [400, 401],
    withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      googleAccessToken(config, signal),
    ),
  );
}

/** Calls a Google API as the user, giving each request its own time limit. */
export function googleRequest<T>(
  url: URL,
  token: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return refusedAs(
    // 403 is also a missing scope. Google uses it for some rate limits too,
    // which this misreports, but those are rare for one user's requests.
    [401, 403],
    withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      getJson<T>(url, { ...init, headers, signal }),
    ),
  );
}

/** `request`, rethrowing an HTTP error with one of `statuses` as GoogleAccessError. */
async function refusedAs<T>(
  statuses: number[],
  request: Promise<T>,
): Promise<T> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof HttpError && statuses.includes(err.status)) {
      throw new GoogleAccessError(err.message, { cause: err });
    }
    throw err;
  }
}
