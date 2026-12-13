import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HistoryStore, RETENTION_DAYS } from './history.js';

const DAY = 86_400_000;
const imp = (extra = {}) => ({ kind: 'import' as const, trigger: 'auto' as const, ok: true, added: 1, updated: 0, archived: 0, ...extra });

async function store(now = () => Date.parse('2026-12-12T10:00:00Z')) {
  const dir = await mkdtemp(join(tmpdir(), 'tomeru-history-'));
  const path = join(dir, 'h', 'history.json');
  const s = new HistoryStore(path, now);
  await s.load();
  return { s, dir, path, now };
}

describe('HistoryStore', () => {
  it('lists newest first and pages with "before"', async () => {
    let t = Date.parse('2026-12-12T10:00:00Z');
    const { s } = await store(() => (t += 60_000));
    for (let i = 0; i < 12; i++) await s.add(imp({ added: i }));
    const first = s.list();
    expect(first.entries.map((e) => (e as { added: number }).added)).toEqual([11, 10, 9, 8, 7]);
    expect(first.hasMore).toBe(true);
    const next = s.list({ before: first.entries.at(-1)!.id, limit: 5 });
    expect(next.entries.map((e) => (e as { added: number }).added)).toEqual([6, 5, 4, 3, 2]);
    const last = s.list({ before: next.entries.at(-1)!.id, limit: 5 });
    expect(last.entries).toHaveLength(2);
    expect(last.hasMore).toBe(false);
  });

  it('keeps only the last 90 days', async () => {
    let t = Date.parse('2026-01-01T00:00:00Z');
    const { s, path } = await store(() => t);
    await s.add(imp({ added: 1 }));
    t += (RETENTION_DAYS - 1) * DAY;
    await s.add(imp({ added: 2 }));
    expect(s.list({ limit: 10 }).entries).toHaveLength(2);
    t += 2 * DAY; // the first one is now 91 days old
    await s.add(imp({ added: 3 }));
    expect(s.list({ limit: 10 }).entries.map((e) => (e as { added: number }).added)).toEqual([3, 2]);
    expect(JSON.parse(await readFile(path, 'utf8'))).toHaveLength(2);
  });

  it('survives a restart', async () => {
    const { s, path, now } = await store();
    await s.add(imp({ added: 7 }));
    await s.add({ kind: 'update', trigger: 'manual', ok: false, from: '0.1.0', to: '0.2.0', rolledBack: true, error: 'did not start' });
    const again = new HistoryStore(path, now);
    await again.load();
    expect(again.list().entries).toHaveLength(2);
    expect(again.lastImport()?.added).toBe(7);
  });

  it('writes a private file and leaves no temp files', async () => {
    const { s, path } = await store();
    await s.add(imp());
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(path, '..'))).toEqual(['history.json']);
  });

  it('shortens and flattens an error, and omits it when there is none', async () => {
    const { s } = await store();
    const e = await s.add(imp({ ok: false, error: `line1\n   line2 ${'x'.repeat(1000)}` }));
    expect(e.error!.length).toBeLessThanOrEqual(300);
    expect(e.error).not.toMatch(/\n/);
    const ok = await s.add(imp());
    expect('error' in ok).toBe(false);
  });

  it('drops entries that do not look right instead of failing to start', async () => {
    const { path, now } = await store();
    await mkdir(join(path, '..'), { recursive: true });
    const good = { id: 'a', at: '2026-12-12T09:00:00.000Z', ok: true, kind: 'import', trigger: 'auto', added: 1, updated: 0, archived: 0 };
    await writeFile(path, JSON.stringify([good, { nope: 1 }, 42, null, { ...good, id: 'b', at: 'not a date' }]));
    const s = new HistoryStore(path, now);
    await s.load();
    expect(s.list({ limit: 10 }).entries.map((e) => e.id)).toEqual(['a']);
  });

  it('starts empty when the file is missing, and fails clearly on broken JSON', async () => {
    const { s, path, now } = await store();
    expect(s.list().entries).toEqual([]);
    await s.add(imp());
    await writeFile(path, '{');
    await expect(new HistoryStore(path, now).load()).rejects.toThrow(/not valid JSON/);
  });

  it('keeps every entry when adds overlap', async () => {
    const { s } = await store();
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.add(imp({ added: i }))));
    expect(s.list({ limit: 100 }).entries).toHaveLength(20);
    expect(new Set(s.list({ limit: 100 }).entries.map((e) => e.id)).size).toBe(20);
  });

  it('lastAutoImport ignores manual imports', async () => {
    const { s } = await store();
    await s.add(imp({ trigger: 'auto', added: 1 }));
    await s.add(imp({ trigger: 'manual', added: 2 }));
    expect(s.lastImport()?.trigger).toBe('manual');
    expect(s.lastAutoImport()?.added).toBe(1);
  });

  it('finds the last import and the last good one', async () => {
    let t = Date.parse('2026-12-12T10:00:00Z');
    const { s } = await store(() => (t += 1000));
    await s.add(imp({ added: 1 }));
    await s.add(imp({ ok: false, error: 'login expired' }));
    expect(s.lastImport()?.ok).toBe(false);
    expect(s.lastSuccessfulImport()?.added).toBe(1);
  });

  it('clamps the page size and treats an unknown "before" as the end', async () => {
    const { s } = await store();
    await s.add(imp());
    expect(s.list({ limit: 0 }).entries).toHaveLength(1);
    expect(s.list({ before: 'nope' }).entries).toEqual([]);
  });

  it('stops showing expired entries while idle, without a new add', async () => {
    let t = Date.parse('2026-01-01T00:00:00Z');
    const { s } = await store(() => t);
    await s.add(imp());
    t += 91 * DAY;
    expect(s.list().entries).toEqual([]);
    expect(s.lastImport()).toBeUndefined();
  });

  it('removes expired entries from the file when it loads', async () => {
    let t = Date.parse('2026-01-01T00:00:00Z');
    const { s, path } = await store(() => t);
    await s.add(imp());
    t += 100 * DAY;
    await new HistoryStore(path, () => t).load();
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([]);
  });

  it('orders by instant even when the file used other offsets', async () => {
    const { path, now } = await store();
    await mkdir(join(path, '..'), { recursive: true });
    const base = { ok: true, kind: 'import', trigger: 'auto', added: 0, updated: 0, archived: 0 };
    await writeFile(path, JSON.stringify([
      { ...base, id: 'older', at: '2026-12-12T12:00:00+02:00' }, // 10:00Z
      { ...base, id: 'newer', at: '2026-12-12T11:00:00Z' },
    ]));
    const s = new HistoryStore(path, now);
    await s.load();
    expect(s.list().entries.map((e) => e.id)).toEqual(['newer', 'older']);
  });

  it('keeps order when two entries are added in the same millisecond', async () => {
    const { s } = await store(() => Date.parse('2026-12-12T10:00:00Z'));
    for (let i = 0; i < 5; i++) await s.add(imp({ added: i }));
    expect(s.list().entries.map((e) => (e as { added: number }).added)).toEqual([4, 3, 2, 1, 0]);
    expect(s.lastImport()?.added).toBe(4);
  });
});
