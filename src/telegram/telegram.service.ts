import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Telegraf } from 'telegraf';
import type { Env } from '../config/env.validation.js';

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

  async send(text: string): Promise<void> {
    await this.bot.telegram.sendMessage(this.chatId, text);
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
