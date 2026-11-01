import type Anthropic from '@anthropic-ai/sdk';

/**
 * Returns `output` from Claude's reply, or throws if Claude didn't finish the
 * reply or produced nothing: refusals and truncated replies would deliver
 * something broken. `what` names the output in the error.
 */
export function finishedOutput<T>(
  message: { stop_reason: Anthropic.Beta.BetaStopReason | null },
  output: T | null | undefined,
  what: string,
): T {
  if (message.stop_reason !== 'end_turn' || !output) {
    throw new Error(
      `Claude returned no ${what} (stop_reason: ${message.stop_reason})`,
    );
  }
  return output;
}
