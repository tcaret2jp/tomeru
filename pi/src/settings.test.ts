import { mkdtemp, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SettingsError, SettingsStore, mergeSettings } from './settings.js';

const ID = '434fdf11aa0380b8a085000b782a9f8c';

describe('mergeSettings', () => {
  it('changes only what is given', () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { importFrequency: 'daily' });
    expect(s.importFrequency).toBe('daily');
    expect(s.notion).toEqual(DEFAULT_SETTINGS.notion);
  });

  it('normalizes Notion IDs to dashed lowercase', () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { notion: { booksDataSourceId: ID.toUpperCase() } });
    expect(s.notion.booksDataSourceId).toBe('434fdf11-aa03-80b8-a085-000b782a9f8c');
  });

  it('does not mutate the base', () => {
    const base = structuredClone(DEFAULT_SETTINGS);
    mergeSettings(base, { notion: { booksDataSourceId: ID } });
    expect(base).toEqual(DEFAULT_SETTINGS);
  });

  it.each([
    [{ importFrequency: 'weekly' }],
    [{ notion: { booksDataSourceId: 'not-an-id' } }],
    [{ notion: { other: ID } }],
    [{ theme: 'dark' }],
    ['hourly'],
  ])('rejects %j', (patch) => {
    expect(() => mergeSettings(DEFAULT_SETTINGS, patch)).toThrow(SettingsError);
  });
});

describe('SettingsStore', () => {
  it('starts from defaults, saves privately, and reloads', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'marginalia-state-')), 'sub', 'settings.json');
    const store = new SettingsStore(path);
    expect(await store.load()).toEqual(DEFAULT_SETTINGS);
    await store.update({ importFrequency: 'off' });
    expect(JSON.parse(await readFile(path, 'utf8')).importFrequency).toBe('off');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await new SettingsStore(path).load()).importFrequency).toBe('off');
  });

  it('keeps every change when updates overlap', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'marginalia-state-')), 'settings.json');
    const store = new SettingsStore(path);
    await store.load();
    await Promise.all([
      store.update({ importFrequency: 'daily' }),
      store.update({ notion: { booksDataSourceId: ID } }),
    ]);
    const saved = await new SettingsStore(path).load();
    expect(saved.importFrequency).toBe('daily');
    expect(saved.notion.booksDataSourceId).not.toBe('');
  });

  it('does not save or apply an invalid update', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'marginalia-state-')), 'settings.json');
    const store = new SettingsStore(path);
    await store.load();
    await expect(store.update({ importFrequency: 'weekly' })).rejects.toThrow(SettingsError);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    await expect(store.update({ importFrequency: 'daily' })).resolves.toMatchObject({ importFrequency: 'daily' });
  });

  it('does not lose an update that overlaps a reload', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'marginalia-state-')), 'settings.json');
    const store = new SettingsStore(path);
    await store.load();
    await Promise.all([store.load(), store.update({ importFrequency: 'daily' }), store.load()]);
    expect(store.get().importFrequency).toBe('daily');
    await store.update({ notion: { booksDataSourceId: ID } });
    expect((await new SettingsStore(path).load()).importFrequency).toBe('daily');
  });

  it('leaves no temp files behind', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'marginalia-state-'));
    const store = new SettingsStore(join(dir, 'settings.json'));
    await store.load();
    await store.update({ importFrequency: 'off' });
    expect(await readdir(dir)).toEqual(['settings.json']);
  });
});
