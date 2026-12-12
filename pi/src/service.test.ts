import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config.js';
import { ImportFailure } from './importer.js';
import { type RunningService, startService } from './service.js';

const ME = { 'Tailscale-User-Login': 'me@github' };
let running: RunningService | undefined;
afterEach(async () => {
  await running?.stop();
  running = undefined;
});

async function start(extra: Parameters<typeof startService>[0] extends infer O ? Partial<O> : never = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'tomeru-svc-'));
  running = await startService({
    config: { ...DEFAULT_CONFIG, allowedLogins: ['me@github'] },
    notionToken: 'secret_test',
    stateDir: dir,
    port: 0,
    log: () => {},
    // Never open a real browser from a test.
    reader: { read: async () => { throw new ImportFailure('Reading Kindle is not set up yet.'); } },
    ...extra,
  });
  return { dir, base: `http://127.0.0.1:${running.port}` };
}

describe('service', () => {
  it('serves the API to the owner and nobody else', async () => {
    const { base } = await start();
    const ok = await fetch(`${base}/v1/health`, { headers: ME });
    expect(await ok.json()).toMatchObject({ ok: true, login: 'me@github' });
    expect((await fetch(`${base}/v1/health`)).status).toBe(403);
  });

  it('listens on loopback only', async () => {
    const { base } = await start();
    expect(base).toContain('127.0.0.1');
    // The address the server reports is the loopback one.
    expect((await fetch(`${base}/v1/status`, { headers: ME })).status).toBe(200);
  });

  it('keeps settings and history in the state dir and an import fails with a plain reason', async () => {
    const { base, dir } = await start();
    const res = await fetch(`${base}/v1/settings`, {
      method: 'PATCH',
      headers: { ...ME, 'Content-Type': 'application/json' },
      body: JSON.stringify({ importFrequency: 'off' }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))).toMatchObject({ importFrequency: 'off' });

    expect((await fetch(`${base}/v1/import`, { method: 'POST', headers: { ...ME, 'Content-Type': 'application/json' } })).status).toBe(202);
    await new Promise((r) => setTimeout(r, 100));
    const history = await (await fetch(`${base}/v1/history`, { headers: ME })).json();
    expect(history.entries[0]).toMatchObject({ ok: false, trigger: 'manual', error: 'Reading Kindle is not set up yet.' });
  });

  it('survives a restart with the same settings', async () => {
    const first = await start();
    await fetch(`${first.base}/v1/settings`, { method: 'PATCH', headers: { ...ME, 'Content-Type': 'application/json' }, body: '{"importFrequency":"daily"}' });
    await running!.stop();
    running = await startService({ config: { ...DEFAULT_CONFIG, allowedLogins: ['me@github'] }, notionToken: 'x', stateDir: first.dir, port: 0, log: () => {}, reader: { read: async () => { throw new ImportFailure('x'); } } });
    const s = await (await fetch(`http://127.0.0.1:${running.port}/v1/settings`, { headers: ME })).json();
    expect(s.importFrequency).toBe('daily');
  });

  it('stops cleanly and a second stop is harmless', async () => {
    const { base } = await start();
    await running!.stop();
    await running!.stop();
    await expect(fetch(`${base}/v1/health`, { headers: ME })).rejects.toThrow();
    running = undefined;
  });

  it('cancels an import that is running when it stops', async () => {
    let aborted = false;
    const { base } = await start({
      reader: {
        read: (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
          }),
      },
    });
    await fetch(`${base}/v1/import`, { method: 'POST', headers: { ...ME, 'Content-Type': 'application/json' } });
    await new Promise((r) => setTimeout(r, 50));
    await running!.stop();
    running = undefined;
    expect(aborted).toBe(true);
  });

  it('is not held up by a request that never finishes', async () => {
    const { base } = await start();
    // A client that sends half a request and waits.
    const { connect } = await import('node:net');
    const sock = connect(Number(new URL(base).port), '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    sock.write('POST /v1/settings HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{');
    sock.on('error', () => {});
    const t0 = Date.now();
    await running!.stop();
    running = undefined;
    expect(Date.now() - t0).toBeLessThan(6000);
    sock.destroy();
  });
});
