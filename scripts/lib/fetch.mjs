// fetch with retries of transient errors (ADR 0012), shared by the registry client and the GitHub client. Built-in modules only:
// the sign job runs without npm (M1).
import { duration } from './log.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits before each retry of a transient error: a step fails only when its error persists.
export const RETRY_DELAYS = [2000, 4000, 8000];
// Statuses of a transient error: a rate limit, a server or gateway error.
const transient = (status) => status === 429 || status >= 500;

// fetch, retrying network errors and transient statuses after each of delays; the last response or error stands. Logs each
// retry with the URL's origin and path only, never a header: a query, such as a pre-signed URL's, can hold a credential.
export async function fetchRetrying(url, options, delays, log) {
  const { origin, pathname } = new URL(url);
  for (let retry = 0; ; retry++) {
    let res;
    let error;
    try {
      res = await fetch(url, options);
    } catch (err) {
      if (retry >= delays.length) throw err;
      error = err.cause?.message ?? err.message;
    }
    if (res && (!transient(res.status) || retry >= delays.length)) return res;
    await res?.body?.cancel();
    log(`retry ${retry + 1}/${delays.length} in ${duration(delays[retry])}: ${options.method ?? 'GET'} ${origin}${pathname}: ${error ?? `HTTP ${res.status}`}`);
    await sleep(delays[retry]);
  }
}
