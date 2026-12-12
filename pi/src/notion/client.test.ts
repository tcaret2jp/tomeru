import { describe, expect, it } from 'vitest';
import { NotionClient, NotionError, NOTION_VERSION, parseRetryAfter } from './client.js';

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

function setup(responses: Array<Response | Error>, extra: Partial<ConstructorParameters<typeof NotionClient>[0]> = {}) {
  const calls: Array<{ url: string; init: RequestInit; at: number }> = [];
  const sleeps: number[] = [];
  let clock = 0;
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, at: clock });
    const r = responses.shift();
    if (!r) throw new Error('unexpected extra request');
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  const client = new NotionClient({
    token: 'secret_token_xyz',
    fetch: fetchFn,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    ...extra,
  });
  return { client, calls, sleeps, at: () => clock };
}

describe('NotionClient', () => {
  it('sends auth and version headers and a JSON body', async () => {
    const { client, calls } = setup([json({ ok: 1 })]);
    await expect(client.request('POST', '/v1/search', { page_size: 1 })).resolves.toEqual({ ok: 1 });
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer secret_token_xyz');
    expect(h['Notion-Version']).toBe(NOTION_VERSION);
    expect(calls[0]!.url).toBe('https://api.notion.com/v1/search');
    expect(calls[0]!.init.body).toBe('{"page_size":1}');
  });

  it.each(['/v1/../v2/x', '/v1/%2e%2e/x', '@evil.example/v1/x', '//evil.example/v1/x', 'https://evil.example/v1/x', '/v2/x', 'v1/x'])(
    'refuses to send the token to %s',
    (path) => {
      const { client, calls } = setup([]);
      expect(() => client.request('GET', path)).toThrow(RangeError);
      expect(calls).toHaveLength(0);
    },
  );

  it('spaces requests to about 3 per second', async () => {
    const { client, calls } = setup([json({}), json({}), json({}), json({})]);
    await Promise.all([1, 2, 3, 4].map(() => client.request('GET', '/v1/users/me')));
    const times = calls.map((c) => c.at);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(334);
  });

  it('waits for Retry-After on 429 and retries even a write', async () => {
    const { client, calls } = setup([
      json({ code: 'rate_limited' }, { status: 429, headers: { 'retry-after': '2' } }),
      json({ ok: true }),
    ]);
    await expect(client.request('POST', '/v1/pages', {})).resolves.toEqual({ ok: true });
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(2000);
  });

  it('makes requests queued behind an exhausted 429 wait for the cooldown', async () => {
    const { client, calls } = setup(
      [json({}, { status: 429, headers: { 'retry-after': '5' } }), json({ ok: 'second' })],
      { maxRetries: 0 },
    );
    const first = client.request('GET', '/v1/a').catch((e: unknown) => e);
    const second = client.request('GET', '/v1/b');
    expect(await first).toBeInstanceOf(NotionError);
    await expect(second).resolves.toEqual({ ok: 'second' });
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(5000);
  });

  it('retries a read after 5xx and network errors with growing backoff', async () => {
    const { client, calls } = setup([json({}, { status: 503 }), new TypeError('fetch failed'), json({ ok: true })]);
    await expect(client.request('GET', '/v1/x')).resolves.toEqual({ ok: true });
    const gaps = [calls[1]!.at - calls[0]!.at, calls[2]!.at - calls[1]!.at];
    expect(gaps[0]).toBeGreaterThanOrEqual(500);
    expect(gaps[1]).toBeGreaterThan(gaps[0]!);
  });

  it('does not replay a write after a 5xx or network error unless told it is safe', async () => {
    const a = setup([json({}, { status: 502 })]);
    await expect(a.client.request('POST', '/v1/pages', {})).rejects.toBeInstanceOf(NotionError);
    expect(a.calls).toHaveLength(1);

    const b = setup([new TypeError('reset')]);
    await expect(b.client.request('POST', '/v1/pages', {})).rejects.toMatchObject({ code: 'network' });
    expect(b.calls).toHaveLength(1);

    const c = setup([json({}, { status: 502 }), json({ ok: true })]);
    await expect(c.client.request('PATCH', '/v1/pages/x', {}, { idempotent: true })).resolves.toEqual({ ok: true });
  });

  it('does not retry a 4xx and reports the Notion code', async () => {
    const { client, calls } = setup([json({ code: 'object_not_found', message: 'nope' }, { status: 404 })]);
    const err = await client.request('GET', '/v1/pages/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotionError);
    expect((err as NotionError).status).toBe(404);
    expect((err as NotionError).code).toBe('object_not_found');
    expect(calls).toHaveLength(1);
  });

  it('makes exactly maxRetries + 1 attempts, and the queue keeps working', async () => {
    const { client, calls } = setup(
      [...Array.from({ length: 3 }, () => json({}, { status: 500 })), json({ ok: true })],
      { maxRetries: 2 },
    );
    const failed = client.request('GET', '/v1/x').catch((e: unknown) => e);
    const next = client.request('GET', '/v1/y');
    expect(await failed).toBeInstanceOf(NotionError);
    await expect(next).resolves.toEqual({ ok: true });
    expect(calls.map((c) => c.url.slice(-2))).toEqual(['/x', '/x', '/x', '/y']);
  });

  it('never leaks the token from errors, server messages or the network', async () => {
    const t = 'secret_token_xyz';
    const net = setup(Array.from({ length: 10 }, () => new TypeError(`boom ${t}`)));
    const e1 = (await net.client.request('GET', '/v1/x').catch((e: unknown) => e)) as NotionError;
    expect(e1.message).not.toContain(t);

    const http = setup([json({ code: `c_${t}`, message: `echo ${t}` }, { status: 400, statusText: t })]);
    const e2 = (await http.client.request('GET', '/v1/x').catch((e: unknown) => e)) as NotionError;
    expect(e2.message).not.toContain(t);
    expect(e2.code).not.toContain(t);
  });

  it('retries when reading a successful body fails', async () => {
    const broken = new Response(
      new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }),
      { status: 200 },
    );
    const { client, calls } = setup([broken, json({ ok: true })]);
    await expect(client.request('GET', '/v1/x')).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it('reports a successful non-JSON body without retrying', async () => {
    const { client, calls } = setup([new Response('<html>', { status: 200 })]);
    await expect(client.request('GET', '/v1/x')).rejects.toThrow(/invalid JSON/);
    expect(calls).toHaveLength(1);
  });

  it('rejects a queued request at once when its caller cancels', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/slow')) await gate;
      return json({});
    }) as unknown as typeof fetch;
    const client = new NotionClient({ token: 't', fetch: fetchFn, sleep: async () => {}, now: () => 0 });
    const slow = client.request('GET', '/v1/slow');
    const ac = new AbortController();
    const queued = client.request('GET', '/v1/queued', undefined, { signal: ac.signal });
    ac.abort();
    await expect(queued).rejects.toMatchObject({ code: 'cancelled' });
    release();
    await slow;
  });

  it('waits out a Retry-After longer than one minute', async () => {
    const { client, calls } = setup([json({}, { status: 429, headers: { 'retry-after': '150' } }), json({ ok: true })]);
    await client.request('GET', '/v1/x');
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(150_000);
  });

  it('keeps the token out of messages even if it is in the path', async () => {
    const { client } = setup([json({}, { status: 404 })]);
    const err = (await client.request('GET', '/v1/pages/secret_token_xyz?x=secret_token_xyz').catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain('secret_token_xyz');
  });

  it('stops when the caller cancels', async () => {
    const { client, calls } = setup([json({ never: true })]);
    const ac = new AbortController();
    ac.abort();
    await expect(client.request('GET', '/v1/x', undefined, { signal: ac.signal })).rejects.toMatchObject({ code: 'cancelled' });
    expect(calls).toHaveLength(0);
  });

  it('rejects settings that would disable throttling or retries', () => {
    const t = 'x';
    expect(() => new NotionClient({ token: t, ratePerSecond: 0 })).toThrow(RangeError);
    expect(() => new NotionClient({ token: t, maxRetries: Infinity })).toThrow(RangeError);
    expect(() => new NotionClient({ token: t, timeoutMs: -1 })).toThrow(RangeError);
    expect(() => new NotionClient({ token: t, timeoutMs: 1.5 })).toThrow(RangeError);
    expect(() => new NotionClient({ token: t, timeoutMs: 3e9 })).toThrow(RangeError);
    expect(() => new NotionClient({ token: '' })).toThrow(RangeError);
  });

  it('serializes the body once, before any request', () => {
    const { client, calls } = setup([]);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => client.request('POST', '/v1/pages', circular)).toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates, capped', () => {
    expect(parseRetryAfter('2', 0)).toBe(2000);
    expect(parseRetryAfter(new Date(5000).toUTCString(), 1000)).toBe(4000);
    expect(parseRetryAfter('99999999', 0)).toBe(3_600_000);
    expect(parseRetryAfter('-5', 0)).toBe(0);
    expect(parseRetryAfter('soon', 0)).toBeUndefined();
    expect(parseRetryAfter(null, 0)).toBeUndefined();
  });
});
