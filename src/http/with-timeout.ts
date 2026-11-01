/**
 * Runs `load`, aborting its `signal` after `ms` so a hung API can't stall the
 * caller.
 */
export async function withTimeout<T>(
  ms: number,
  load: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`timed out after ${ms}ms`)),
    ms,
  );
  try {
    return await load(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
