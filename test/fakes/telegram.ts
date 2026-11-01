import type { Telegraf } from 'telegraf';
import type { Update } from 'telegraf/types';

/**
 * Gives the bot the identity getMe would, so handleUpdate() can route
 * commands without calling Telegram.
 */
export function fakeBotInfo(bot: Telegraf): void {
  bot.botInfo = {
    id: 1,
    is_bot: true,
    first_name: 'Orbit',
    username: 'orbit_bot',
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };
}

/** An update carrying a `/command [args]` message from `chatId`. */
export function commandUpdate(chatId: number, text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: chatId, type: 'private', first_name: 'User' },
      from: { id: chatId, is_bot: false, first_name: 'User' },
      text,
      entities: [
        { type: 'bot_command', offset: 0, length: text.split(' ')[0].length },
      ],
    },
  };
}
