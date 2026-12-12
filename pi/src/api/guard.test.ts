import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const ORIGIN = 'https://marginalia.example.app';
const app = createApp({ allowedLogins: ['me@github'], allowedOrigins: [ORIGIN], version: '9.9.9' });
const ME = { 'Tailscale-User-Login': 'me@github' };

const get = (headers: Record<string, string> = {}, path = '/v1/health') => app.request(path, { headers });

describe('identity', () => {
  it('lets the owner in and says who they are', async () => {
    const res = await get(ME);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: '9.9.9', login: 'me@github' });
  });

  it('refuses a request that did not come through the tailnet', async () => {
    const res = await get();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'not_on_tailnet' });
  });

  it('refuses another Tailscale user', async () => {
    const res = await get({ 'Tailscale-User-Login': 'other@github' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'login_not_allowed' });
  });

  it('refuses everyone when no login is allowed', async () => {
    const closed = createApp({ allowedLogins: [], allowedOrigins: [] });
    expect((await closed.request('/v1/health', { headers: ME })).status).toBe(403);
  });

  it('does not reveal anything about routes to a stranger', async () => {
    expect((await get({}, '/v1/does-not-exist')).status).toBe(403);
  });

  it('is case sensitive about the login, as Tailscale reports it', async () => {
    expect((await get({ 'Tailscale-User-Login': 'ME@github' })).status).toBe(403);
  });
});

describe('CORS', () => {
  it('answers the preflight of the allowed origin, without an identity header', async () => {
    const res = await app.request('/v1/health', {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Content-Type');
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('answers the private network preflight Chrome sends', async () => {
    const res = await app.request('/v1/health', {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Private-Network': 'true' },
    });
    expect(res.headers.get('Access-Control-Allow-Private-Network')).toBe('true');
  });

  it('does not answer the preflight of another origin', async () => {
    const res = await app.request('/v1/health', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('refuses a request from another origin even with the right login', async () => {
    const res = await get({ ...ME, Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'origin_not_allowed' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('refuses a look-alike origin', async () => {
    for (const o of [`${ORIGIN}.evil.example`, ORIGIN + '/', 'http://marginalia.example.app', 'null']) {
      expect((await get({ ...ME, Origin: o })).status).toBe(403);
    }
  });

  it('adds the CORS headers to the real response from the allowed origin', async () => {
    const res = await get({ ...ME, Origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it('lets the browser read the reason for a refusal from the allowed origin', async () => {
    const res = await get({ Origin: ORIGIN });
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it('does not allow all origins when none is configured', async () => {
    const none = createApp({ allowedLogins: ['me@github'], allowedOrigins: [] });
    const res = await none.request('/v1/health', { headers: { ...ME, Origin: ORIGIN } });
    expect(res.status).toBe(403);
  });
});

describe('responses', () => {
  it('are never cached and not sniffed', async () => {
    const res = await get(ME);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('give a plain 404 to the owner and no error text on failure', async () => {
    const res = await get(ME, '/v1/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('hides the cause of an internal error', async () => {
    const boom = createApp({ allowedLogins: ['me@github'], allowedOrigins: [] });
    boom.get('/v1/boom', () => {
      throw new Error('secret highlight text');
    });
    const res = await boom.request('/v1/boom', { headers: ME });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
  });

  it('keeps the message of an internal error out of the log too', async () => {
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.join(' '));
    try {
      const boom = createApp({ allowedLogins: ['me@github'], allowedOrigins: [] });
      boom.get('/v1/boom', () => {
        throw new Error('secret highlight text');
      });
      await boom.request('/v1/boom', { headers: ME });
    } finally {
      console.error = orig;
    }
    expect(logged.join('\n')).not.toContain('secret');
    expect(logged.join('\n')).toContain('Error');
  });
});
