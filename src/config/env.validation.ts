import Joi from 'joi';

export interface Env {
  PORT: number;
  CHROMA_URL: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
}

const envSchema = Joi.object<Env>({
  PORT: Joi.number().port().required(),
  CHROMA_URL: Joi.string().uri().required(),
  TELEGRAM_BOT_TOKEN: Joi.string().required(),
  // Numeric so it can be compared with incoming ctx.chat.id.
  TELEGRAM_CHAT_ID: Joi.string()
    .pattern(/^-?\d+$/)
    .required(),
}).unknown(true);

export function validateEnv(raw: Record<string, unknown>): Env {
  const { error, value } = envSchema.validate(raw, { abortEarly: false });
  if (error) {
    throw new Error(`Invalid environment: ${error.message}`);
  }
  return value;
}
