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
    },
  },
});
