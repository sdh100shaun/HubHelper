import { NOTIFIER_HTTP_TIMEOUT_MS } from '../defaults.js';
import { NotifierHttpError } from './retry.js';

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number }>;

/** POST a JSON body, failing on non-2xx responses or after `timeoutMs`. */
export async function postJson(
  channel: string,
  url: string,
  body: unknown,
  fetchImpl: FetchLike = fetch,
  timeoutMs = NOTIFIER_HTTP_TIMEOUT_MS
): Promise<void> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new NotifierHttpError(channel, response.status);
  }
}
