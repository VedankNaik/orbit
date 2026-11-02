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

/**
 * An update for a tap from `chatId` on an inline button whose callback data
 * is `data`, on message `messageId`.
 */
export function callbackUpdate(
  chatId: number,
  messageId: number,
  data: string,
): Update {
  return {
    update_id: 2,
    callback_query: {
      id: 'callback-1',
      chat_instance: 'instance-1',
      from: { id: chatId, is_bot: false, first_name: 'User' },
      data,
      message: {
        message_id: messageId,
        date: 0,
        chat: { id: chatId, type: 'private', first_name: 'User' },
        text: 'Draft',
      },
    },
  };
}

/** Payloads of the calls made to Telegram's `method` through `callApi`. */
export function callsTo(
  callApi: { mock: { calls: unknown[][] } },
  method: string,
): Record<string, any>[] {
  return (callApi.mock.calls as [string, Record<string, any>][])
    .filter(([m]) => m === method)
    .map(([, payload]) => payload);
}

/** An update carrying a voice note from `chatId`, stored as file `fileId`. */
export function voiceUpdate(chatId: number, fileId: string): Update {
  return {
    update_id: 3,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: chatId, type: 'private', first_name: 'User' },
      from: { id: chatId, is_bot: false, first_name: 'User' },
      voice: {
        file_id: fileId,
        file_unique_id: `${fileId}-unique`,
        duration: 3,
        mime_type: 'audio/ogg',
      },
    },
  };
}
