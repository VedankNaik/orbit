# OpenAI Whisper for Voice Notes, despite ADR 0001

ADR 0001 rejected OpenAI for embeddings partly for adding a second LLM vendor. Voice Notes (#19) need speech-to-text, which Anthropic doesn't offer, so a second vendor is unavoidable here; the ticket names OpenAI's `whisper-1`, and it is used for transcription only. Embeddings stay on Voyage and answers on Claude.

The audio is downloaded from Telegram into memory and sent straight to Whisper, never written to a temp file, so there is nothing to clean up afterwards.

## Consequences

`OPENAI_API_KEY` is required at boot, like every other key, even if no Voice Note is ever sent. Telegram names Voice Notes `.oga`, which Whisper rejects, so Orbit sends them as `voice.ogg` (the same OGG/Opus audio).
