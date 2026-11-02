import Joi from 'joi';
import { MEETING_LEAD_MINUTES } from '../nudger/meeting-lead.js';

export interface Env {
  PORT: number;
  CHROMA_URL: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  ANTHROPIC_API_KEY: string;
  TZ: string;
  OPENWEATHER_API_KEY: string;
  WEATHER_CITY: string;
  NEWSAPI_KEY: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REFRESH_TOKEN: string;
  NOTES_DIR: string;
  VOYAGE_API_KEY: string;
  GROQ_API_KEY: string;
  TODO_FILE: string;
  NUDGER_INTERVAL_MINUTES: number;
  NUDGER_STATE_FILE: string;
}

const envSchema = Joi.object<Env>({
  PORT: Joi.number().port().required(),
  CHROMA_URL: Joi.string().uri().required(),
  TELEGRAM_BOT_TOKEN: Joi.string().required(),
  // Numeric so it can be compared with incoming ctx.chat.id.
  TELEGRAM_CHAT_ID: Joi.string()
    .pattern(/^-?\d+$/)
    .required(),
  ANTHROPIC_API_KEY: Joi.string().required(),
  // IANA zone; defines "today" for the Briefing's calendar section.
  TZ: Joi.string()
    .custom((value: string, helpers) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: value });
        return value;
      } catch {
        return helpers.error('any.invalid');
      }
    })
    .required(),
  OPENWEATHER_API_KEY: Joi.string().required(),
  WEATHER_CITY: Joi.string().required(),
  NEWSAPI_KEY: Joi.string().required(),
  GOOGLE_CLIENT_ID: Joi.string().required(),
  GOOGLE_CLIENT_SECRET: Joi.string().required(),
  GOOGLE_REFRESH_TOKEN: Joi.string().required(),
  // Directory of markdown notes the RAG Ingest reads, searched recursively.
  NOTES_DIR: Joi.string().required(),
  VOYAGE_API_KEY: Joi.string().required(),
  // Groq's Whisper transcribes Voice Notes sent to the bot.
  GROQ_API_KEY: Joi.string().required(),
  // Markdown checkbox list the Nudger reads for overdue todos.
  TODO_FILE: Joi.string().required(),
  // How often the Nudger checks. At most its meeting lead, so no
  // meeting starts between two checks unalerted.
  NUDGER_INTERVAL_MINUTES: Joi.number()
    .integer()
    .min(1)
    .max(MEETING_LEAD_MINUTES)
    .default(5),
  // Where the Nudger records what it's alerted on, so a restart doesn't
  // alert again.
  NUDGER_STATE_FILE: Joi.string().default('data/nudger.json'),
}).unknown(true);

export function validateEnv(raw: Record<string, unknown>): Env {
  const { error, value } = envSchema.validate(raw, { abortEarly: false });
  if (error) {
    throw new Error(`Invalid environment: ${error.message}`);
  }
  return value;
}
