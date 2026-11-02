/** A non-2xx response, with its status so callers can tell failures apart. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: URL,
    method: string,
  ) {
    super(`${method} ${url.host} → ${status}`);
  }
}

/** Fetches `url` and parses its JSON body, throwing HttpError on a non-2xx status. */
export async function getJson<T>(url: URL, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new HttpError(res.status, url, init?.method ?? 'GET');
  }
  return (await res.json()) as T;
}
