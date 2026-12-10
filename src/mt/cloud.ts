/** What the translation services over HTTP (AI Gateway, PLaMo API) share. */

export type CloudRequest = {
  fetch: typeof fetch;
  url: string;
  apiKey: string;
  method: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
  /** The service as the messages name it ("AI Gateway"). */
  service: string;
  /** The message for an error status; `body` is the response text. */
  error: (status: number, body: string) => Error;
};

/** One JSON request with a bearer key. A failure says which service and what went wrong, in Japanese. */
export async function requestJson(r: CloudRequest): Promise<unknown> {
  let res: Response;
  try {
    res = await r.fetch(r.url, {
      method: r.method,
      headers: {
        Authorization: `Bearer ${r.apiKey}`,
        ...(r.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(r.body === undefined ? {} : { body: JSON.stringify(r.body) }),
      ...(r.signal ? { signal: r.signal } : {}),
    });
  } catch (e) {
    if (r.signal?.aborted) throw e;
    throw new Error(`${r.service} に接続できませんでした`);
  }
  if (!res.ok) throw r.error(res.status, await res.text().catch(() => ''));
  try {
    return await res.json();
  } catch (e) {
    if (r.signal?.aborted) throw e;
    // A proxy or captive portal answers 200 with a page of its own.
    throw new Error(`${r.service} の応答を読めませんでした`);
  }
}

/** The service's own `{ error: { message } }` or `{ message }`, cut short, or the raw body. */
export function errorDetail(body: string): string {
  let detail = '';
  try {
    const json = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
    detail = String(json.error?.message ?? json.message ?? '') || body;
  } catch {
    detail = body;
  }
  return detail.slice(0, 200);
}

/** Runs the checks of a prepare() with a time limit: 準備 disables every control while it waits. */
export async function withinPrepare<T>(service: string, ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(ms);
  try {
    return await run(signal);
  } catch (e) {
    if (signal.aborted) throw new Error(`${service} が応答しません`);
    throw e;
  }
}
