import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { googleAccessToken } from '../google/access-token.js';
import { getJson } from '../http/get-json.js';
import { withTimeout } from '../http/with-timeout.js';

/** An unread Gmail message, as Triage reads it. */
export interface Email {
  /** Gmail's message id. */
  id: string;
  threadId: string;
  /** The RFC 2822 Message-ID header, for threading a reply to it. */
  messageId?: string;
  from: string;
  subject: string;
  /** The plain-text body, or Gmail's snippet if the email has none. */
  body: string;
}

interface MessagePart {
  mimeType: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: MessagePart[];
}

interface MessageResponse {
  id: string;
  threadId: string;
  snippet: string;
  payload: MessagePart;
}

interface ListResponse {
  // Omitted entirely when nothing matches.
  messages?: { id: string }[];
}

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const UNREAD_QUERY = 'is:unread in:inbox';
const UNREAD_LIMIT = 10;
const FETCH_TIMEOUT_MS = 10_000;

/** Reads the user's Gmail through the Gmail API. */
@Injectable()
export class GmailService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /** The 10 most recent unread inbox emails, newest first. */
  async unread(): Promise<Email[]> {
    const token = await withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      googleAccessToken(this.config, signal),
    );
    const get = <T>(url: URL) =>
      withTimeout(FETCH_TIMEOUT_MS, (signal) =>
        getJson<T>(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        }),
      );

    const url = new URL(`${GMAIL_API}/messages`);
    url.searchParams.set('q', UNREAD_QUERY);
    url.searchParams.set('maxResults', String(UNREAD_LIMIT));
    const { messages = [] } = await get<ListResponse>(url);

    return Promise.all(
      messages.map(async ({ id }) =>
        toEmail(
          await get<MessageResponse>(
            new URL(`${GMAIL_API}/messages/${id}?format=full`),
          ),
        ),
      ),
    );
  }
}

function toEmail({ id, threadId, snippet, payload }: MessageResponse): Email {
  const header = (name: string) =>
    payload.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())
      ?.value;
  return {
    id,
    threadId,
    messageId: header('Message-ID'),
    from: header('From') ?? '(unknown sender)',
    subject: header('Subject') ?? '(no subject)',
    body: plainText(payload)?.trim() || snippet,
  };
}

/** The first text/plain part's text, searching nested multiparts. */
function plainText(part: MessagePart): string | undefined {
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return Buffer.from(part.body.data, 'base64url').toString('utf8');
  }
  for (const child of part.parts ?? []) {
    const text = plainText(child);
    if (text) return text;
  }
  return undefined;
}
