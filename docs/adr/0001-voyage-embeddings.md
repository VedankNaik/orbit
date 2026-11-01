# Voyage AI for embeddings, not Anthropic

The RAG spec (#2, #11) called for "Anthropic embeddings", but Anthropic has no embeddings API, so Chunks and RAG Query questions are embedded with Voyage AI's `voyage-4`, the provider Anthropic's docs recommend. Local all-MiniLM via Chroma's default embedding function was rejected for weaker retrieval and a heavy ONNX dependency, and OpenAI for adding a second LLM vendor.

## Consequences

Every stored vector belongs to one model: switching provider or model means re-embedding every Note, and queries must use the same model with `input_type: 'query'`.
