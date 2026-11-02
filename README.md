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

## Notes (RAG)

The Ingest re-indexes the markdown Notes in `NOTES_DIR` so `/ask` answers from them:

- **Nightly at midnight IST**: the [RAG Ingest](n8n/rag-ingest.json) Trigger calls `POST /rag/ingest`.
- **On demand**: open RAG Ingest in n8n and click **Execute workflow**.

Each run's last node, _Log Ingest result_, records the chunk count in the n8n execution log (e.g. `Indexed 12 chunks from 3 notes (4 newly embedded, 1 removed)`).

To ask by voice, send the bot a Voice Note instead of `/ask`: Whisper, hosted by Groq, transcribes it (needs `GROQ_API_KEY`) and the answer arrives as text. The audio is held in memory only, never written to disk.

## Email

Send the `/emails` Command to run Triage on your 10 most recent unread inbox emails. Each urgent or FYI email arrives as its own message with a drafted reply and two buttons:

- **Approve** saves the reply to Gmail Drafts, in the email's thread, for you to send from Gmail.
- **Discard** drops it.

Orbit never sends email. Pending drafts live in memory, so a restart forgets them; run `/emails` again.

Orbit's language model runs on Groq's free tier, which allows only a few thousand tokens a minute, so a Triage of 10 emails can take a few minutes. Orbit waits out each rate limit on its own. If the daily limit is spent, `/emails` apologises; try again the next day.

## Tasks

The `/task` Command works on your default Google Tasks list:

- `/task list` sends your open Tasks, numbered, with subtasks indented under their parent.
- `/task add <text>` creates a Task at the top of the list.
- `/task done <n>` completes Task `n` from the last `/task list`. The numbers stay put until you list again, even after adding a Task; a restart forgets them.

## n8n workflows

Each n8n workflow is a Trigger, kept in [n8n/](n8n/) as exported JSON. On every `docker compose up`, the `n8n-import` service imports and publishes every workflow in [n8n/](n8n/) before n8n starts, so edits made in the n8n editor are overwritten. To change a workflow, edit it in the editor, then export it over the committed file:

```bash
docker compose exec n8n n8n export:workflow --id=orbitDailyBrief1 --pretty --output=/tmp/wf.json
docker compose cp n8n:/tmp/wf.json n8n/daily-briefing.json
```

| Workflow       | ID                 | File                                               |
| -------------- | ------------------ | -------------------------------------------------- |
| Daily Briefing | `orbitDailyBrief1` | [n8n/daily-briefing.json](n8n/daily-briefing.json) |
| RAG Ingest     | `orbitRagIngest01` | [n8n/rag-ingest.json](n8n/rag-ingest.json)         |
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
