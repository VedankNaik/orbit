import Joi from 'joi';

export interface Env {
  PORT: number;
  CHROMA_URL: string;
}

const envSchema = Joi.object<Env>({
  PORT: Joi.number().port().required(),
  CHROMA_URL: Joi.string().uri().required(),
}).unknown(true);

export function validateEnv(raw: Record<string, unknown>): Env {
  const { error, value } = envSchema.validate(raw, { abortEarly: false });
  if (error) {
    throw new Error(`Invalid environment: ${error.message}`);
  }
  return value;
}
