# orbit

Personal AI assistant — everything revolves around you.

NestJS backend (reasoning), n8n (triggers), Chroma (vector DB), all run with Docker Compose.

## Quickstart

```bash
cp .env.example .env   # then fill in every empty value (see comments in the file)
docker compose up --build
```

| Service | URL                   |
| ------- | --------------------- |
| Orbit   | http://localhost:3000 |
| n8n     | http://localhost:5678 |
| Chroma  | http://localhost:8000 |

`GET /health` returns `{"status":"ok"}`. Orbit validates its config at boot ([src/config/env.validation.ts](src/config/env.validation.ts)) and refuses to start if a variable is missing or malformed.

Inside the Compose network, n8n reaches Orbit at `http://orbit:3000`.

## Briefing

Two ways to get the Briefing in Telegram:

- **Daily at 8am IST**: the [Daily Briefing](n8n/daily-briefing.json) Trigger calls `GET /briefing/run`.
- **On demand**: send the `/briefing` Command to the bot from the chat set in `TELEGRAM_CHAT_ID`.

## n8n workflows

Each n8n workflow is a Trigger, kept in [n8n/](n8n/) as exported JSON. On every `docker compose up`, the `n8n-import` service imports and publishes the Daily Briefing workflow before n8n starts, so edits made in the n8n editor are overwritten. To change a workflow, edit it in the editor, then export it over the committed file:

```bash
docker compose exec n8n n8n export:workflow --id=orbitDailyBrief1 --pretty --output=/tmp/wf.json
docker compose cp n8n:/tmp/wf.json n8n/daily-briefing.json
```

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
