# Orbit — Project Handoff

## What is Orbit

Personal AI assistant built to learn modern AI engineering and display on portfolio. Three goals: learn the tech, use it daily, showcase on GitHub.

## Final Decisions

### Name
**Orbit** — everything revolves around you.

### Stack

| Layer | Technology | Why |
|---|---|---|
| Backend | NestJS (TypeScript) | Enterprise standard, profile weight, DI maps cleanly to agent modules |
| LLM | `openai/gpt-oss-120b` on Groq (free tier) | Free with no card; was Claude until ADR 0003 |
| Speech-to-text | Whisper on Groq (free tier) | Voice Notes; see ADR 0002 |
| Embeddings | Voyage AI `voyage-4` | Anthropic has no embeddings API; see ADR 0001 |
| Agent orchestration | LangGraph.js (`@langchain/langgraph`) | Industry standard for stateful agents, appears on job descriptions |
| Vector DB / RAG | Chroma | Easy local setup, JS client available |
| Visual orchestration | n8n (self-hosted via Docker) | Provides visual workflow diagram for portfolio, triggers NestJS via HTTP |
| Delivery | Telegraf (Telegram Bot) | Dead simple, works on phone instantly |
| Calendar + Email | Google Calendar API + Gmail API | Core integrations |
| News + Weather | NewsAPI + OpenWeatherMap | Daily briefing data sources |
| Infrastructure | Docker Compose | Runs everything (NestJS + n8n + Chroma) locally and on VPS |
| Deployment | Railway or DigitalOcean | "Production" matters for portfolio |

### Why NestJS over plain TS
- Agents exposed as HTTP endpoints (n8n calls them)
- Modules map to features (BriefingModule, EmailModule, RAGModule)
- Built-in cron via `@nestjs/schedule`
- Looks significantly better on profile

### Why not n8n for everything
n8n hides the engineering. Built core logic in NestJS so you can explain every layer in interviews. n8n is the visible orchestration layer only.

### Why not LangChain/Vercel AI SDK as primary
Raw HTTP calls to the model API for primitives first. LangGraph only when agent state gets complex. Learn what frameworks abstract before using them.

### Cost
$0/month. Groq's and Voyage's free tiers cover personal use; the trade-off is Groq's rate limits (see ADR 0003).

---

## Architecture

```
n8n (triggers, visual layer)
    │
    │ HTTP calls
    ▼
NestJS (orbit backend)
    ├── BriefingModule   → fetches weather/news/calendar → LLM summarizes → Telegram
    ├── EmailModule      → reads Gmail → LangGraph agent triages → drafts replies
    ├── RAGModule        → Chroma vector DB → query your notes/docs
    ├── NudgerModule     → monitors todos + calendar → proactive Telegram alerts
    └── TelegramModule   → Telegraf bot, receives commands, delivers responses
```

---

## Project Structure

```
orbit/
├── src/
│   ├── briefing/
│   │   ├── briefing.module.ts
│   │   ├── briefing.service.ts    # agent logic
│   │   └── briefing.controller.ts # HTTP endpoint n8n calls
│   ├── email/
│   │   ├── email.module.ts
│   │   ├── email.service.ts
│   │   └── email.controller.ts
│   ├── rag/
│   │   ├── rag.module.ts
│   │   ├── rag.service.ts
│   │   └── rag.controller.ts
│   ├── nudger/
│   ├── telegram/
│   │   ├── telegram.module.ts
│   │   └── telegram.service.ts
│   └── app.module.ts
├── docker-compose.yml
├── .env
└── package.json
```

---

## Build Order (each feature teaches something new)

1. **Daily briefing** — raw API calls, async, external APIs, basic LLM summarization
2. **Second brain / RAG** — embeddings, vector DB, chunking, retrieval
3. **Email triage** — tool use, structured outputs, human-in-loop approval
4. **Proactive nudger** — LangGraph agents, state machines, scheduling
5. **Voice** — Whisper API, audio pipelines, latency

---

## First Steps

```bash
npm i -g @nestjs/cli
nest new orbit
cd orbit
npm install @nestjs/schedule @nestjs/config
npm install telegraf
npm install -D @types/node
```

Start with `BriefingModule`:
- `GET /briefing/run` endpoint
- Fetch weather (OpenWeatherMap) + news (NewsAPI) + calendar (Google Calendar API)
- Pass to the LLM: "summarize my day"
- Send result to Telegram
- n8n calls this endpoint on cron (8am daily)

---

## Portfolio Notes

- Add architecture diagram to README
- Screenshot n8n workflow
- Record demo GIF of Telegram receiving morning briefing
- Deploy to Railway/DigitalOcean — "production" matters
- README tags: `TypeScript` `NestJS` `AI Agents` `LangGraph` `RAG` `Vector DB` `n8n` `Groq` `Docker`

---

## Key Constraints / Decisions Made

- **Language:** TypeScript (user is JS/TS fullstack, no reason to fight Python)
- **No Vercel AI SDK** until a chat UI is needed
- **No LangGraph** until agent state actually gets complex (briefing doesn't need it)
- **n8n as trigger layer only** — all reasoning stays in NestJS
- **Chroma over Pinecone** — local first, no managed service cost
- **Telegram over web UI** — fastest to ship, works on phone, no frontend needed yet
