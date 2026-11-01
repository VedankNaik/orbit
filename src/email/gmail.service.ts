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
  /** Where the sender wants replies to go, if not to `from`. */
  replyTo?: string;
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

/** Reads the user's Gmail and saves drafts to it, through the Gmail API. */
@Injectable()
export class GmailService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /** The 10 most recent unread inbox emails, newest first. */
  async unread(): Promise<Email[]> {
    const token = await this.accessToken();
    const url = new URL(`${GMAIL_API}/messages`);
    url.searchParams.set('q', UNREAD_QUERY);
    url.searchParams.set('maxResults', String(UNREAD_LIMIT));
    const { messages = [] } = await this.request<ListResponse>(url, token);

    return Promise.all(
      messages.map(async ({ id }) =>
        toEmail(
          await this.request<MessageResponse>(
            new URL(`${GMAIL_API}/messages/${id}?format=full`),
            token,
          ),
        ),
      ),
    );
  }

  /**
   * Saves `body` to Gmail Drafts as a reply in `email`'s thread. Only ever
   * creates a draft: Orbit never sends email.
   */
  async createDraft(email: Email, body: string): Promise<void> {
    await this.request(
      new URL(`${GMAIL_API}/drafts`),
      await this.accessToken(),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            threadId: email.threadId,
            raw: Buffer.from(replyMessage(email, body)).toString('base64url'),
          },
        }),
      },
    );
  }

  private accessToken(): Promise<string> {
    return withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      googleAccessToken(this.config, signal),
    );
  }

  /** Calls the Gmail API, giving each request its own time limit. */
  private request<T>(url: URL, token: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return withTimeout(FETCH_TIMEOUT_MS, (signal) =>
      getJson<T>(url, { ...init, headers, signal }),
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
    replyTo: header('Reply-To'),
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

/** An RFC 2822 plain-text reply to `email`, threaded under it. */
function replyMessage(email: Email, body: string): string {
  const subject = /^re:/i.test(email.subject)
    ? email.subject
    : `Re: ${email.subject}`;
  const headers = [
    `To: ${encodeAddress(email.replyTo ?? email.from)}`,
    `Subject: ${encodeHeader(subject)}`,
    ...(email.messageId
      ? [
          `In-Reply-To: ${oneLine(email.messageId)}`,
          `References: ${oneLine(email.messageId)}`,
        ]
      : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  // RFC 2045 caps base64 lines at 76 characters.
  const lines =
    Buffer.from(body)
      .toString('base64')
      .match(/.{1,76}/g) ?? [];
  return `${headers.join('\r\n')}\r\n\r\n${lines.join('\r\n')}`;
}

/**
 * A header value from an incoming email, on one line: a line break in it
 * would let the sender add headers (say, Bcc) to the user's reply.
 */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/** `value` as a header, RFC 2047-encoded if it isn't plain ASCII. */
function encodeHeader(value: string): string {
  const line = oneLine(value);
  return PRINTABLE_ASCII.test(line)
    ? line
    : `=?UTF-8?B?${Buffer.from(line).toString('base64')}?=`;
}

/**
 * An address header such as `Name <a@b.c>`, as is if ASCII; otherwise only
 * the name is encoded, since the address must stay readable.
 */
function encodeAddress(value: string): string {
  const line = oneLine(value);
  const match = line.match(/^"?(.*?)"?\s*<([^>]+)>$/);
  if (PRINTABLE_ASCII.test(line) || !match) return line;
  return `${encodeHeader(match[1])} <${match[2]}>`;
}
