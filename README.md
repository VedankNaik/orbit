# orbit

Personal AI assistant — everything revolves around you.

NestJS backend (reasoning), n8n (triggers), Chroma (vector DB), all run with Docker Compose.

## Quickstart

```bash
cp .env.example .env   # then fill in N8N_ENCRYPTION_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
docker compose up --build
```

| Service | URL                   |
| ------- | --------------------- |
| Orbit   | http://localhost:3000 |
| n8n     | http://localhost:5678 |
| Chroma  | http://localhost:8000 |

`GET /health` returns `{"status":"ok"}`. Orbit validates its config at boot ([src/config/env.validation.ts](src/config/env.validation.ts)) and refuses to start if a variable is missing or malformed.

Inside the Compose network, n8n reaches Orbit at `http://orbit:3000`.

## Local development

```bash
npm install
docker compose up chroma -d
npm run start:dev
```

## Tests

```bash
npm test          # unit
npm run test:e2e  # HTTP
```
