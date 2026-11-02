import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    env: {
      PORT: '3000',
      CHROMA_URL: 'http://localhost:8000',
      TELEGRAM_BOT_TOKEN: '123456:test-token',
      TELEGRAM_CHAT_ID: '42',
      ANTHROPIC_API_KEY: 'test-anthropic-key',
      TZ: 'Asia/Kolkata',
      OPENWEATHER_API_KEY: 'test-weather-key',
      WEATHER_CITY: 'Pune',
      NEWSAPI_KEY: 'test-news-key',
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      GOOGLE_REFRESH_TOKEN: 'test-refresh-token',
      NOTES_DIR: './notes',
      VOYAGE_API_KEY: 'test-voyage-key',
      OPENAI_API_KEY: 'test-openai-key',
      TODO_FILE: './todo.md',
    },
  },
});
