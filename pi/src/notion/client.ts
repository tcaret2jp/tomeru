const API_ORIGIN = 'https://api.notion.com';
export const NOTION_VERSION = '2025-09-03';

export class NotionError extends Error {
  override name = 'NotionError';
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface NotionClientOptions {
  token: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Requests per second. Notion allows an average of 3. */
  ratePerSecond?: number;
  /** Retries after the first attempt. */
  maxRetries?: number;
  /** Timeout of one attempt (request and reading the body). */
  timeoutMs?: number;
}

export interface RequestOptions {
  /**
   * The request is safe to send twice (reads, searches, idempotent updates).
   * Only these are retried after a timeout, network error or 5xx, because the
   * first attempt may have been applied. A 429 is always retried: Notion did
   * not process the request.
   */
  idempotent?: boolean;
  /** Cancels the call: while queued, while waiting, and in flight. */
  signal?: AbortSignal;
}

const MAX_SLEEP_MS = 60_000;
/** A server-requested wait longer than this is treated as this long. */
const MAX_RETRY_AFTER_MS = 60 * 60_000;

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

function abortError(): NotionError {
  return new NotionError('Notion request was cancelled', 0, 'cancelled');
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a positive finite number`);
  return value;
}

/** Retry-After as seconds or an HTTP date, in ms, capped. */
export function parseRetryAfter(header: string | null, now: number): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const secs = Number(header);
  let ms: number;
  if (Number.isFinite(secs)) ms = secs * 1000;
  else {
    const at = Date.parse(header);
    if (Number.isNaN(at)) return undefined;
    ms = at - now;
  }
  return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}

/**
 * A small Notion API client that stays inside Notion's limits: it spaces
 * requests out (3 per second), waits out 429 Retry-After for every queued
 * request, and retries transient failures with backoff. Requests run one at
 * a time. Surfaced error text never contains the token.
 */
export class NotionClient {
  private readonly token: string;
  private readonly doFetch: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly gap: number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private queue: Promise<unknown> = Promise.resolve();
  /** Earliest time the next request may start. Moved forward by 429s too. */
  private nextSlot = 0;

  constructor(opts: NotionClientOptions) {
    if (opts.token === '') throw new RangeError('token must not be empty');
    this.token = opts.token;
    this.doFetch = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? Date.now;
    this.gap = Math.ceil(1000 / positive(opts.ratePerSecond ?? 3, 'ratePerSecond'));
    const retries = opts.maxRetries ?? 5;
    if (!Number.isInteger(retries) || retries < 0 || retries > 20) {
      throw new RangeError('maxRetries must be an integer from 0 to 20');
    }
    this.maxRetries = retries;
    const timeout = opts.timeoutMs ?? 30_000;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
      throw new RangeError('timeoutMs must be an integer from 1 to 2147483647');
    }
    this.timeoutMs = timeout;
  }

  /** Call the API. `path` must start with /v1/. */
  request<T = unknown>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    // Everything that can throw before sending is done once, up front.
    const url = this.resolve(path);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const idempotent = options.idempotent ?? method === 'GET';
    const run = this.queue.then(() => this.send<T>(method, url, path, payload, idempotent, options.signal));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return options.signal ? raceAbort(run, options.signal) : run;
  }

  private resolve(path: string): string {
    const url = new URL(path, API_ORIGIN);
    if (url.origin !== API_ORIGIN || !url.pathname.startsWith('/v1/') || !path.startsWith('/v1/')) {
      throw new RangeError('path must be an api.notion.com /v1/ path');
    }
    return url.href;
  }

  /** Redact the token from text that came from outside (server or network). */
  private clean(text: string): string {
    return text.split(this.token).join('[redacted]');
  }

  private async waitForSlot(signal?: AbortSignal): Promise<void> {
    // Sleep in bounded steps and look again: a 429 may have moved the deadline.
    for (let wait = this.nextSlot - this.now(); wait > 0; wait = this.nextSlot - this.now()) {
      await this.sleep(Math.min(wait, MAX_SLEEP_MS), signal);
    }
    this.nextSlot = Math.max(this.now(), this.nextSlot) + this.gap;
  }

  private async send<T>(
    method: string,
    url: string,
    path: string,
    payload: string | undefined,
    idempotent: boolean,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    // Only the path (no query) goes into messages, with the token redacted.
    path = this.clean(path.split('?')[0]!);
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortError();
      await this.waitForSlot(signal);

      const attemptSignal = AbortSignal.timeout(this.timeoutMs);
      const combined = signal ? AbortSignal.any([signal, attemptSignal]) : attemptSignal;
      const canRetry = attempt < this.maxRetries;
      let res: Response;
      try {
        res = await this.doFetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Notion-Version': NOTION_VERSION,
            ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: payload,
          signal: combined,
        });
        if (res.ok) {
          // The body is part of the attempt: a timeout here is retried like any other.
          const text = await res.text();
          try {
            return JSON.parse(text) as T;
          } catch {
            throw new NotionError(`Notion ${method} ${path} returned invalid JSON`, res.status);
          }
        }
      } catch (err) {
        if (err instanceof NotionError) throw err;
        if (signal?.aborted) throw abortError();
        if (canRetry && idempotent) {
          await this.sleep(backoff(attempt), signal);
          continue;
        }
        throw new NotionError(`Notion ${method} ${path} failed: network error or timeout`, 0, 'network');
      }

      // A failed response. Read it fully so the connection is released.
      let code: string | undefined;
      let message = '';
      try {
        const j = JSON.parse(await res.text()) as { code?: unknown; message?: unknown };
        if (typeof j.code === 'string') code = this.clean(j.code).slice(0, 100);
        if (typeof j.message === 'string') message = this.clean(j.message).slice(0, 500);
      } catch {
        /* no usable error body */
      }

      if (signal?.aborted) throw abortError();
      if (res.status === 429) {
        // Everything queued behind this request must wait too.
        const wait = parseRetryAfter(res.headers.get('retry-after'), this.now()) ?? backoff(attempt);
        this.nextSlot = Math.max(this.nextSlot, this.now() + wait);
        if (canRetry) continue;
      } else if (res.status >= 500 && canRetry && idempotent) {
        await this.sleep(backoff(attempt), signal);
        continue;
      }
      throw new NotionError(
        `Notion ${method} ${path} failed (${res.status}${code ? ` ${code}` : ''})${message ? `: ${message}` : ''}`,
        res.status,
        code,
      );
    }
  }
}

/** Reject as soon as the caller aborts, without disturbing the queue behind it. */
function raceAbort<T>(run: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    run.catch(() => undefined);
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    run.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function backoff(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** attempt);
}
