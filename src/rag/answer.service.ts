import { Injectable } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { finishedOutput } from '../anthropic/finished-output.js';

/** The answer to a RAG Query and the Notes it draws from. */
export interface RagAnswer {
  answer: string;
  sources: string[];
}

/** A retrieved Chunk and the Note it came from. */
export interface RetrievedChunk {
  text: string;
  source: string;
}

/** The answer to a RAG Query that no Note answers. */
export const NO_NOTES: RagAnswer = {
  answer: "I don't have notes on that.",
  sources: [],
};

// Haiku keeps answering from a few Chunks cheap.
const ANSWER_MODEL = 'claude-haiku-5-5';
const ANSWER_MAX_TOKENS = 4096;
const ANSWER_PROMPT = `You answer the user's questions from their own markdown notes, read on a phone in Telegram.

Answer only from the note excerpts provided; never add facts. Write plain text with no Markdown, and keep it short.

List in sources the note path of every excerpt your answer draws from. If the excerpts don't answer the question, give an empty sources list.`;
const ANSWER_FORMAT = jsonSchemaOutputFormat({
  type: 'object',
  properties: {
    answer: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
  },
  required: ['answer', 'sources'],
  additionalProperties: false,
});

/** Has Claude answer a question from retrieved Chunks. */
@Injectable()
export class AnswerService {
  constructor(private readonly anthropic: Anthropic) {}

  /**
   * Answers `question` from `chunks`, citing only Notes among them, or
   * NO_NOTES if Claude finds none of them answers it.
   */
  async answer(question: string, chunks: RetrievedChunk[]): Promise<RagAnswer> {
    const excerpts = chunks
      .map(
        ({ text, source }) =>
          `<excerpt source="${source}">\n${text}\n</excerpt>`,
      )
      .join('\n');
    const response = await this.anthropic.messages.parse({
      model: ANSWER_MODEL,
      max_tokens: ANSWER_MAX_TOKENS,
      output_config: { effort: 'low', format: ANSWER_FORMAT },
      system: ANSWER_PROMPT,
      messages: [
        {
          role: 'user',
          content: `${excerpts}\n<question>\n${question}\n</question>`,
        },
      ],
    });
    const { answer, sources } = finishedOutput(
      response,
      response.parsed_output,
      'answer',
    );

    // Only a Note Claude was actually given can back the answer.
    const given = new Set(chunks.map((c) => c.source));
    const cited = [...new Set(sources)].filter((s) => given.has(s));
    return cited.length ? { answer, sources: cited } : NO_NOTES;
  }
}

/** The answer as text, ending with the Notes it cites. */
export function withSources({ answer, sources }: RagAnswer): string {
  return sources.length
    ? `${answer}\n\nSources: ${sources.join(', ')}`
    : answer;
}
