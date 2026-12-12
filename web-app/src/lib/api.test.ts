import { describe, expect, it } from 'vitest';
import { ApiFailure, PiClient } from './api.js';

const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const fail = (async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
const kind = async (p: Promise<unknown>) => p.then(() => 'ok', (e: ApiFailure) => e.kind);

describe('PiClient', () => {
  it('returns the body on success', async () => {
    const c = new PiClient('https://pi', reply(200, { ok: true, version: '1', login: 'me' }));
    expect((await c.health()).login).toBe('me');
  });
  it('maps failures to kinds', async () => {
    expect(await kind(new PiClient('https://pi', fail).health())).toBe('unreachable');
    expect(await kind(new PiClient('https://pi', reply(403, { error: 'not_on_tailnet' })).health())).toBe('denied');
    expect(await kind(new PiClient('https://pi', reply(409, { error: 'busy' })).importNow())).toBe('busy');
    expect(await kind(new PiClient('https://pi', reply(400, { error: 'bad_request', detail: 'x' })).saveSettings({}))).toBe('bad_request');
    expect(await kind(new PiClient('https://pi', reply(500, { error: 'internal_error' })).status())).toBe('server');
  });
  it('sends JSON only for bodies, never cookies, never from cache', async () => {
    let seen: RequestInit | undefined;
    const c = new PiClient('https://pi', (async (_u: unknown, i: RequestInit) => ((seen = i), new Response('{}'))) as unknown as typeof fetch);
    await c.importNow();
    expect(seen).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', headers: { 'Content-Type': 'application/json' } });
    await c.status();
    expect(seen!.headers).toBeUndefined();
  });
  it('encodes search text and ids', async () => {
    const urls: string[] = [];
    const c = new PiClient('https://pi', (async (u: string) => (urls.push(u), new Response('{"books":[],"archived":true}'))) as unknown as typeof fetch);
    await c.books('a b&c');
    await c.undoHighlight('x/y');
    expect(urls).toEqual(['https://pi/v1/books?q=a%20b%26c', 'https://pi/v1/highlights/x%2Fy/archive']);
  });
});
