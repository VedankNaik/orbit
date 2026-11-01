import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Telegraf } from 'telegraf';
import type { Env } from '../config/env.validation.js';

// Telegram rejects a message text longer than this.
const MAX_MESSAGE_LENGTH = 4096;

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

  /** Sends `text`, as several messages if it's over Telegram's limit. */
  async send(text: string): Promise<void> {
    for (const part of splitMessage(text)) {
      await this.bot.telegram.sendMessage(this.chatId, part);
    }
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
