# Groq's gpt-oss-120b instead of Claude, to run Orbit free

Orbit is a personal project meant to cost nothing to run. Claude needs paid API credit, so the Briefing, RAG Query answers, and Triage's sorting and Email Drafts now use `openai/gpt-oss-120b` on Groq. Groq's free tier needs no payment method, and Orbit already holds a Groq key for Whisper (ADR 0002). Groq's own docs say it doesn't train on API data. That matters because Triage sends it email contents.

Rejected:
- OpenRouter's free models: 50 requests a day without bought credit, which two `/emails` runs could use up. Their hosts may log or train on prompts.
- Google Gemini's free tier: free-tier prompts may be used to improve Google's products, and those prompts would include email contents.
- A local model through Ollama: needs more RAM than a laptop comfortably spares, and is slow on a CPU.

gpt-oss-120b is one of the few Groq models with strict JSON-schema output, which the RAG Query answer and Triage's sorting rely on. Groq has retired its Llama models.

## Consequences

- Quality is a step below Claude, most noticeably in Email Drafts. The user reviews every draft anyway.
- The free tier allows about 8,000 tokens a minute and 200,000 a day. LlmService therefore sends one request at a time and, on a 429, waits as long as Groq asks before retrying, up to 5 attempts. When Groq asks for more than a minute, which means the daily limit is spent, it fails at once rather than block every request behind it. Server errors and network failures are retried with backoff. A reply Groq rejects as not matching the schema counts as unfinished, the same as a cut-off reply, so one odd email doesn't sink a Triage. Email bodies are cut to 6,000 characters. A Triage of 10 emails can take a few minutes.
- Every call uses one model. The old split, with Haiku for cheap tasks and Opus for drafts, existed to save money and no longer applies.
- Groq's API follows OpenAI's format, so moving to another host of that format, or back to a paid model, only touches LlmService.
