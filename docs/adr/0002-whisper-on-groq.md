# Whisper on Groq for Voice Notes, despite ADR 0001

ADR 0001 rejected OpenAI for embeddings partly for adding a second LLM vendor. Voice Notes (#19) need speech-to-text, which Anthropic doesn't offer, so a second vendor is unavoidable here. Embeddings stay on Voyage. (ADR 0003 later moved the language model to Groq too.)

The ticket named OpenAI's `whisper-1`, but OpenAI's API needs prepaid credit. Groq hosts the same open Whisper models (`whisper-large-v3-turbo`) behind an OpenAI-compatible endpoint with a free tier that needs no card, and transcribes faster. A self-hosted Whisper container was rejected as slow on CPU and heavy to run alongside Chroma and n8n.

The audio is downloaded from Telegram into memory and sent straight to Groq, never written to a temp file, so there is nothing to clean up afterwards.

## Consequences

`GROQ_API_KEY` is required at boot, like every other key, even if no Voice Note is ever sent. The free tier's rate limits cap how much audio Orbit can transcribe a day. Because the endpoint is OpenAI-compatible, moving to OpenAI later means changing only the URL, model and key. Telegram names Voice Notes `.oga`, so Orbit sends them as `voice.ogg` (the same OGG/Opus audio), an extension every Whisper host accepts.
