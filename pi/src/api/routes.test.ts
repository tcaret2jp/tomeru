import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HistoryStore } from '../history.js';
import { Importer, type KindleSnapshot } from '../importer.js';
import { SettingsStore } from '../settings.js';
import { createApp } from './app.js';

const ME = { 'Tailscale-User-Login': 'me@github' };
const JSON_H = { ...ME, 'Content-Type': 'application/json' };
const ID = '11111111-2222-4333-8444-555555555555';
const empty: KindleSnapshot = { books: [], highlights: [], fullyRead: new Map() };

async function setup(read: () => Promise<KindleSnapshot> = async () => empty) {
  const dir = await mkdtemp(join(tmpdir(), 'marginalia-api-'));
  const settings = new SettingsStore(join(dir, 'settings.json'));
  await settings.load();
  const history = new HistoryStore(join(dir, 'history.json'));
  await history.load();
  const importer = new Importer({
    reader: { read },
    writer: { write: async () => ({ added: 1, updated: 0, archived: 0 }) },
    history,
    log: () => {},
  });
  let changed = 0;
  const app = createApp({
    allowedLogins: ['me@github'],
    allowedOrigins: [],
    version: '1.2.3',
    routes: {
      settings,
      history,
      importer,
      next: () => ({ at: Date.parse('2026-12-12T11:00:00Z'), reason: 'interval' }),
      amazon: () => 'unknown',
      changed: () => void changed++,
    },
  });
  return { app, settings, history, importer, changed: () => changed };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('GET /v1/status', () => {
  it('summarizes the service', async () => {
    const { app, importer } = await setup();
    await importer.run('auto');
    const body = await (await app.request('/v1/status', { headers: ME })).json();
    expect(body).toMatchObject({
      version: '1.2.3',
      importing: { running: false },
      next: { at: '2026-12-12T11:00:00.000Z', reason: 'interval' },
      lastImport: { kind: 'import', ok: true },
      amazon: 'unknown',
    });
    expect(typeof body.lastSuccessfulImportAt).toBe('string');
  });

  it('has nulls before the first import', async () => {
    const { app } = await setup();
    const body = await (await app.request('/v1/status', { headers: ME })).json();
    expect(body.lastImport).toBeNull();
    expect(body.lastSuccessfulImportAt).toBeNull();
  });

  it('says when no automatic import is planned', async () => {
    const { app, settings, history, importer } = await setup();
    const off = createApp({
      allowedLogins: ['me@github'],
      allowedOrigins: [],
      routes: { settings, history, importer, next: () => ({ at: undefined, reason: 'off' }), amazon: () => 'needs_login', changed: () => {} },
    });
    const body = await (await off.request('/v1/status', { headers: ME })).json();
    expect(body).toMatchObject({ next: { at: null, reason: 'off' }, amazon: 'needs_login' });
  });
});

describe('GET /v1/history', () => {
  it('pages the history', async () => {
    const { app, importer } = await setup();
    for (let i = 0; i < 7; i++) await importer.run('auto');
    const first = await (await app.request('/v1/history', { headers: ME })).json();
    expect(first.entries).toHaveLength(5);
    expect(first.hasMore).toBe(true);
    const next = await (await app.request(`/v1/history?limit=5&before=${encodeURIComponent(first.entries[4].id)}`, { headers: ME })).json();
    expect(next.entries).toHaveLength(2);
    expect(next.hasMore).toBe(false);
  });

  it.each(['limit=0', 'limit=abc', 'limit=501', 'limit=-1', 'limit=1e3', 'before='])('rejects %s', async (q) => {
    const { app } = await setup();
    const res = await app.request(`/v1/history?${q}`, { headers: ME });
    expect(res.status).toBe(400);
  });
});

describe('settings', () => {
  it('reads and changes the settings, and tells the scheduler', async () => {
    const { app, changed } = await setup();
    expect(await (await app.request('/v1/settings', { headers: ME })).json()).toMatchObject({ importFrequency: 'hourly' });
    const res = await app.request('/v1/settings', {
      method: 'PATCH',
      headers: JSON_H,
      body: JSON.stringify({ importFrequency: 'daily', notion: { booksDataSourceId: ID } }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ importFrequency: 'daily', notion: { booksDataSourceId: ID } });
    expect(changed()).toBe(1);
    expect(await (await app.request('/v1/settings', { headers: ME })).json()).toMatchObject({ importFrequency: 'daily' });
  });

  it.each([
    [{ importFrequency: 'weekly' }],
    [{ nope: 1 }],
    [{ notion: { booksDataSourceId: 'x' } }],
    [[]],
    ['hourly'],
  ])('rejects %j with a reason, and changes nothing', async (patch) => {
    const { app, changed } = await setup();
    const res = await app.request('/v1/settings', { method: 'PATCH', headers: JSON_H, body: JSON.stringify(patch) });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBeTruthy();
    expect(changed()).toBe(0);
    expect(await (await app.request('/v1/settings', { headers: ME })).json()).toMatchObject({ importFrequency: 'hourly' });
  });

  it('rejects a body that is not JSON', async () => {
    const { app } = await setup();
    const res = await app.request('/v1/settings', { method: 'PATCH', headers: JSON_H, body: '{' });
    expect(res.status).toBe(400);
  });

  it('requires a JSON content type, so a cross-site form cannot change anything', async () => {
    const { app } = await setup();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await app.request('/v1/settings', {
        method: 'PATCH',
        headers: { ...ME, 'Content-Type': type },
        body: '{"importFrequency":"off"}',
      });
      expect(res.status).toBe(400);
    }
    const none = await app.request('/v1/import', { method: 'POST', headers: ME });
    expect(none.status).toBe(400);
  });

  it('refuses a very large body', async () => {
    const { app } = await setup();
    const res = await app.request('/v1/settings', { method: 'PATCH', headers: JSON_H, body: JSON.stringify({ x: 'a'.repeat(300_000) }) });
    expect(res.status).toBe(413);
  });
});

describe('POST /v1/import', () => {
  it('starts an import in the background and answers at once', async () => {
    let release!: () => void;
    const gate = new Promise<KindleSnapshot>((r) => (release = () => r(empty)));
    const { app, history, changed } = await setup(() => gate);
    const res = await app.request('/v1/import', { method: 'POST', headers: JSON_H });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ started: true });
    expect((await (await app.request('/v1/status', { headers: ME })).json()).importing).toMatchObject({ running: true, trigger: 'manual' });
    release();
    await settle();
    expect(history.list().entries[0]).toMatchObject({ trigger: 'manual', ok: true });
    expect(changed()).toBe(1);
  });

  it('says busy while an import is running', async () => {
    let release!: () => void;
    const gate = new Promise<KindleSnapshot>((r) => (release = () => r(empty)));
    const { app } = await setup(() => gate);
    await app.request('/v1/import', { method: 'POST', headers: JSON_H });
    const again = await app.request('/v1/import', { method: 'POST', headers: JSON_H });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe('busy');
    release();
    await settle();
  });

  it('is still owner-only', async () => {
    const { app } = await setup();
    const res = await app.request('/v1/import', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(res.status).toBe(403);
  });

  it('does not crash the process when rescheduling fails afterwards', async () => {
    const { settings, history, importer } = await setup();
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => void unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const quiet = console.error;
    console.error = () => {};
    try {
      const app = createApp({
        allowedLogins: ['me@github'],
        allowedOrigins: [],
        routes: { settings, history, importer, next: () => ({ at: undefined, reason: 'off' }), amazon: () => 'unknown', changed: () => { throw new Error('boom'); } },
      });
      await app.request('/v1/import', { method: 'POST', headers: JSON_H });
      await settle();
      await settle();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      console.error = quiet;
    }
    expect(unhandled).toEqual([]);
  });
});
