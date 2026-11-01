/** Fetches `url` and parses its JSON body, throwing on a non-2xx status. */
export async function getJson<T>(url: URL, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${url.host} → ${res.status}`);
  }
  return (await res.json()) as T;
}
