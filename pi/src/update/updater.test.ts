import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { HistoryStore } from '../history.js';
import { HEALTHY_MS, MAX_STARTS, REPO, Updater, type UpdaterDeps } from './updater.js';
import { compareVersions, parseTag } from './versions.js';

describe('versions', () => {
  it('parses plain tags only', () => {
    expect(parseTag('v1.2.3')).toEqual([1, 2, 3]);
    for (const bad of ['1.2.3', 'v1.2', 'v1.2.3-rc1', 'v1.2.3 ', 'vx', '']) expect(parseTag(bad)).toBeUndefined();
  });
  it('compares numerically', () => {
    expect(compareVersions('v0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', 'v0.1.0')).toBe(0);
    expect(compareVersions('v0.1.0', 'v0.2.0')).toBeLessThan(0);
  });
});

const TAG = 'v0.2.0';
const BASE = `https://github.com/${REPO}/releases/download/${TAG}`;
const archive = Buffer.from('fake archive');
const sha = createHash('sha256').update(archive).digest('hex');
const release = (over: Record<string, unknown> = {}) => ({
  tag_name: TAG, draft: false, prerelease: false,
  assets: [
    { name: `tomeru-${TAG}.tar.gz`, browser_download_url: `${BASE}/tomeru-${TAG}.tar.gz` },
    { name: `tomeru-${TAG}.tar.gz.sha256`, browser_download_url: `${BASE}/tomeru-${TAG}.tar.gz.sha256` },
  ],
  ...over,
});

let root: string, history: HistoryStore, restarts: number, timers: (() => void)[], quiesced: number;
async function make(extra: Partial<UpdaterDeps> = {}, files: Record<string, unknown> = {}) {
  const fetchFn = (async (url: string) => {
    if (url.includes('api.github.com')) return new Response(JSON.stringify(release((files.release as object) ?? {})));
    if (url.endsWith('.sha256')) return new Response(`${files.sha ?? sha}  tomeru.tar.gz\n`);
    return new Response(archive);
  }) as unknown as typeof fetch;
  return new Updater({
    root, version: '0.1.0', history, fetch: fetchFn,
    extract: async (_a, dir) => { await mkdir(join(dir, 'pi', 'dist'), { recursive: true }); if (files.linkMain === true) await symlink('/etc/hostname', join(dir, 'pi', 'dist', 'main.js')); else if (files.noMain !== true) await writeFile(join(dir, 'pi', 'dist', 'main.js'), '//'); },
    quiesce: async () => void quiesced++, restart: () => void restarts++,
    setTimer: (fn) => void timers.push(fn), log: () => {}, ...extra,
  });
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tomeru-upd-'));
  await mkdir(join(root, 'old'), { recursive: true });
  await symlink(join(root, 'old'), join(root, 'current'));
  history = new HistoryStore(join(root, 'h.json')); await history.load();
  restarts = 0; timers = []; quiesced = 0;
});

describe('check', () => {
  it('finds a newer release', async () => {
    const u = await make();
    expect(await u.check()).toBe(TAG);
    expect(u.available()).toBe(TAG);
  });
  it('ignores the same, older, draft and pre-release versions', async () => {
    expect(await (await make({ version: '0.2.0' })).check()).toBeNull();
    expect(await (await make({ version: '0.3.0' })).check()).toBeNull();
    expect(await (await make({}, { release: { draft: true } })).check()).toBeNull();
    expect(await (await make({}, { release: { prerelease: true } })).check()).toBeNull();
    expect(await (await make({}, { release: { tag_name: 'v0.2.0-rc1' } })).check()).toBeNull();
  });
  it('ignores a release whose assets point somewhere else', async () => {
    const assets = [{ name: `tomeru-${TAG}.tar.gz`, browser_download_url: 'https://evil.example/a.tar.gz' }, { name: `tomeru-${TAG}.tar.gz.sha256`, browser_download_url: `${BASE}/tomeru-${TAG}.tar.gz.sha256` }];
    expect(await (await make({}, { release: { assets } })).check()).toBeNull();
  });
});

describe('apply', () => {
  it('installs, switches the link, remembers the old one and restarts', async () => {
    const u = await make(); await u.check();
    await u.apply('manual');
    expect(await readlink(join(root, 'current'))).toBe(join(root, 'releases', TAG));
    expect((await stat(join(root, 'releases', TAG, 'pi', 'dist', 'main.js'))).isFile()).toBe(true);
    expect(JSON.parse(await readFile(join(root, 'update-pending.json'), 'utf8'))).toMatchObject({ from: '0.1.0', fromDir: join(root, 'old'), to: TAG });
    expect(quiesced).toBe(1); expect(restarts).toBe(1);
  });
  it.each([
    ['a wrong checksum', { sha: '0'.repeat(64) }],
    ['a broken checksum file', { sha: 'zzz' }],
    ['a release without the program', { noMain: true }],
    ['a release whose program is a link out of the folder', { linkMain: true }],
  ])('refuses %s, keeps the old version and records the failure', async (_n, files) => {
    const u = await make({}, files); await u.check();
    await expect(u.apply('auto')).rejects.toThrow();
    expect(await readlink(join(root, 'current'))).toBe(join(root, 'old'));
    expect(restarts).toBe(0);
    expect(history.list().entries[0]).toMatchObject({ kind: 'update', ok: false, rolledBack: false });
  });
  it('does nothing without a newer version', async () => {
    await expect((await make()).apply('auto')).rejects.toThrow('no newer');
  });
});

/** Waits for the file writes behind the health timer; a fixed delay is too short on a slow CI machine. */
async function settled(): Promise<void> {
  for (let i = 0; i < 200 && history.list().entries.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
}

describe('after the update', () => {
  async function updated() {
    const u = await make(); await u.check(); await u.apply('auto'); restarts = 0;
    return await make({ version: '0.2.0' });
  }
  it('records success once the new version has stayed up', async () => {
    const n = await updated();
    expect(await n.onStartup()).toBe(false);
    expect(history.list().entries).toHaveLength(0);
    timers[0]!(); await settled();
    expect(history.list().entries[0]).toMatchObject({ kind: 'update', ok: true, from: '0.1.0', to: TAG });
    await expect(stat(join(root, 'update-pending.json'))).rejects.toThrow();
    expect(HEALTHY_MS).toBeGreaterThan(0);
  });
  it('records a rollback made by the guard', async () => {
    const n = await updated();
    const { execFileSync } = await import('node:child_process');
    const guard = join(process.cwd(), 'deploy', 'guard.mjs');
    for (let i = 0; i < MAX_STARTS; i++) execFileSync('node', [guard], { env: { ...process.env, TOMERU_APP_ROOT: root } });
    expect(await readlink(join(root, 'current'))).toBe(join(root, 'releases', TAG)); // still within the allowed starts
    execFileSync('node', [guard], { env: { ...process.env, TOMERU_APP_ROOT: root } });
    expect(await readlink(join(root, 'current'))).toBe(join(root, 'old'));
    const old = await make({ version: '0.1.0' });
    expect(await old.onStartup()).toBe(false);
    expect(history.list().entries[0]).toMatchObject({ ok: false, rolledBack: true, from: '0.1.0', to: TAG });
    await expect(stat(join(root, 'update-rolledback.json'))).rejects.toThrow();
    void n;
  });
  it('goes back when the release says it is another version', async () => {
    await updated();
    const wrong = await make({ version: '0.9.9' });
    expect(await wrong.onStartup()).toBe(true);
    expect(await readlink(join(root, 'current'))).toBe(join(root, 'old'));
    expect(restarts).toBe(1);
  });
  it('does not close a newer update when an older timer fires', async () => {
    const n = await updated();
    await n.onStartup();
    const m = JSON.parse(await readFile(join(root, 'update-pending.json'), 'utf8'));
    await writeFile(join(root, 'update-pending.json'), JSON.stringify({ ...m, id: 'other' }));
    timers[0]!(); await new Promise((r) => setTimeout(r, 300)); // nothing should be written: give it time to
    expect(history.list().entries).toHaveLength(0);
    expect((await stat(join(root, 'update-pending.json'))).isFile()).toBe(true);
  });
  it('clears a marker that belongs to another version', async () => {
    const n = await updated();
    const { rm, symlink: sl } = await import('node:fs/promises');
    await rm(join(root, 'current')); await sl(join(root, 'old'), join(root, 'current'));
    const old = await make({ version: '0.1.0' });
    expect(await old.onStartup()).toBe(false);
    await expect(stat(join(root, 'update-pending.json'))).rejects.toThrow();
    void n;
  });
  it('is quiet when there is no update in progress', async () => {
    expect(await (await make()).onStartup()).toBe(false);
  });
});
