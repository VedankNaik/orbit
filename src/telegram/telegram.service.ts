import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Telegraf, type Telegram } from 'telegraf';
import { message } from 'telegraf/filters';
import type { Env } from '../config/env.validation.js';
import { HttpError } from '../http/get-json.js';
import { withTimeout } from '../http/with-timeout.js';

/** An inline button: its label, and the action button() handlers match. */
export interface Button {
  label: string;
  action: string;
}

type TelegrafSignal = NonNullable<Parameters<Telegram['callApi']>[2]>['signal'];

// Telegram rejects a message text longer than this.
const MAX_MESSAGE_LENGTH = 4096;
// Bounds each send, so a hung Telegram API can't stall the caller.
const SEND_TIMEOUT_MS = 10_000;
// Bounds a voice note's download; Telegram caps bot downloads at 20MB.
const DOWNLOAD_TIMEOUT_MS = 30_000;

@Injectable()
export class TelegramService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(TelegramService.name);
  private readonly chatId: string;
  private polling?: Promise<void>;

  constructor(
    private readonly bot: Telegraf,
    config: ConfigService<Env, true>,
  ) {
    this.chatId = config.get('TELEGRAM_CHAT_ID', { infer: true });
    // Telegraf's default handler rethrows, which would stop polling.
    this.bot.catch((err, ctx) =>
      this.logger.error(`Failed to handle update ${ctx.update.update_id}`, err),
    );
  }

  /**
   * Sends `text`, as several messages if it's over Telegram's limit, giving
   * up on a message Telegram hasn't answered within 10 seconds.
   */
  async send(text: string): Promise<void> {
    for (const part of splitMessage(text)) {
      await withTimeout(SEND_TIMEOUT_MS, (signal) =>
        this.bot.telegram.callApi(
          'sendMessage',
          { chat_id: this.chatId, text: part },
          // Telegraf types it as abort-controller's polyfill, not Node's.
          { signal: signal as TelegrafSignal },
        ),
      );
    }
  }

  /**
   * Sends `text` with a row of inline buttons under it and returns the id of
   * the message carrying them, which button() handlers are passed. Text over
   * Telegram's limit goes first as plain messages.
   */
  async sendWithButtons(text: string, buttons: Button[]): Promise<number> {
    const parts = splitMessage(text);
    for (const part of parts.slice(0, -1)) {
      await this.bot.telegram.sendMessage(this.chatId, part);
    }
    const { message_id } = await this.bot.telegram.sendMessage(
      this.chatId,
      parts[parts.length - 1],
      {
        reply_markup: {
          inline_keyboard: [
            buttons.map(({ label, action }) => ({
              text: label,
              callback_data: action,
            })),
          ],
        },
      },
    );
    return message_id;
  }

  /**
   * Registers a handler for taps on buttons whose action is `action`, passed
   * the id of the message the button is on. When it resolves, the text it
   * returns is sent as a reply and the message's buttons are removed. When it
   * rejects, the user is told and the buttons stay so they can tap again.
   * Taps from any chat other than TELEGRAM_CHAT_ID are ignored. Register
   * before bootstrap, as with command().
   */
  button(
    action: string,
    handler: (messageId: number) => Promise<string>,
  ): void {
    this.bot.action(action, async (ctx) => {
      const messageId = ctx.callbackQuery.message?.message_id;
      if (String(ctx.chat?.id) !== this.chatId || messageId === undefined) {
        return;
      }
      // Telegram rejects an answer that comes too long after the tap, so
      // answer before the handler's (possibly slow) work.
      await ctx.answerCbQuery();
      const replyTo = { reply_parameters: { message_id: messageId } };
      let reply: string;
      try {
        reply = await handler(messageId);
      } catch (err) {
        await this.bot.telegram.sendMessage(
          this.chatId,
          'Something went wrong. Try again.',
          replyTo,
        );
        throw err;
      }
      // Reply first: the handler's work is done even if removing fails.
      await this.bot.telegram.sendMessage(this.chatId, reply, replyTo);
      await ctx.editMessageReplyMarkup(undefined);
    });
  }

  /**
   * Registers a `/name` command handler, passed the trimmed text after the
   * command. Commands from any chat other than TELEGRAM_CHAT_ID are ignored.
   * Must be called before bootstrap (e.g. in onModuleInit) so the handler is
   * in place when polling starts.
   */
  command(name: string, handler: (args: string) => Promise<unknown>): void {
    this.bot.command(name, async (ctx) => {
      if (String(ctx.chat.id) !== this.chatId) return;
      await handler(ctx.payload.trim());
    });
  }

  /**
   * Registers a handler for Voice Notes, passed the downloaded audio. It's
   * held in memory only, never written to disk. Voice Notes from any chat
   * other than TELEGRAM_CHAT_ID are ignored. Register before bootstrap, as
   * with command().
   */
  voice(handler: (audio: File) => Promise<unknown>): void {
    this.bot.on(message('voice'), async (ctx) => {
      if (String(ctx.chat.id) !== this.chatId) return;
      const fileId = ctx.message.voice.file_id;
      let audio: Blob;
      try {
        const file = await withTimeout(SEND_TIMEOUT_MS, (signal) =>
          this.bot.telegram.callApi(
            'getFile',
            { file_id: fileId },
            { signal: signal as TelegrafSignal },
          ),
        );
        // Has file_path already, so this builds the URL without a request.
        const link = await this.bot.telegram.getFileLink(file);
        audio = await withTimeout(DOWNLOAD_TIMEOUT_MS, async (signal) => {
          const res = await fetch(link, { signal });
          if (!res.ok) throw new HttpError(res.status, link, 'GET');
          return res.blob();
        });
      } catch (err) {
        // Reply so the user isn't left waiting; rethrown to be logged.
        await this.send(
          "Sorry, I couldn't get that voice note. Try again later.",
        );
        throw err;
      }
      // Telegram stores Voice Notes as OGG/Opus but names them .oga, an
      // extension Whisper doesn't accept.
      await handler(new File([audio], 'voice.ogg', { type: 'audio/ogg' }));
    });
  }

  onApplicationBootstrap(): void {
    // launch() only settles once polling stops and in-flight updates finish,
    // so keep it to await on shutdown rather than awaiting it here.
    this.polling = this.bot
      .launch(() => this.logger.log('Telegram bot connected'))
      .catch((err: unknown) =>
        this.logger.error('Telegram bot failed to launch', err),
      );
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    try {
      this.bot.stop(signal);
    } catch {
      // Telegraf throws if the bot never finished launching; nothing to stop.
      return;
    }
    await this.polling;
  }
}

/**
 * Splits text into parts within MAX_MESSAGE_LENGTH, at the last line break
 * that fits, or mid-line when a single line is too long.
 */
function splitMessage(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > MAX_MESSAGE_LENGTH) {
    let cut = rest.lastIndexOf('\n', MAX_MESSAGE_LENGTH);
    if (cut <= 0) {
      cut = MAX_MESSAGE_LENGTH;
      // Never split a surrogate pair (e.g. an emoji) in two.
      if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(rest[cut] === '\n' ? cut + 1 : cut);
  }
  parts.push(rest);
  return parts;
}
