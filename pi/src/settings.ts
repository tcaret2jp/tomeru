import { join } from 'node:path';
import type { ImportFrequency, Settings } from '@marginalia/shared';
import { stateDir } from './paths.js';
import { readJsonIfExists, writeJsonAtomic } from './fsutil.js';

export const IMPORT_FREQUENCIES: readonly ImportFrequency[] = ['hourly', 'every6h', 'daily', 'off'];

export const DEFAULT_SETTINGS: Settings = {
  importFrequency: 'hourly',
  notion: { booksDataSourceId: '', highlightsDataSourceId: '' },
};

export class SettingsError extends Error {
  override name = 'SettingsError';
}

const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function notionId(value: unknown, field: string): string {
  if (value === '') return '';
  if (typeof value !== 'string' || !NOTION_ID.test(value)) {
    throw new SettingsError(`"${field}" must be a Notion ID (32 hex characters) or empty`);
  }
  return value.replace(/-/g, '').toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * Apply a partial update (from the web app or a stored file) on top of `base`.
 * Unknown fields are rejected so typos do not silently do nothing.
 */
export function mergeSettings(base: Settings, patch: unknown): Settings {
  if (patch === undefined) return structuredClone(base);
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new SettingsError('settings must be a JSON object');
  }
  const p = patch as Record<string, unknown>;
  const unknown = Object.keys(p).filter((k) => k !== 'importFrequency' && k !== 'notion');
  if (unknown.length > 0) throw new SettingsError(`unknown setting(s): ${unknown.join(', ')}`);

  const next = structuredClone(base);
  if (p.importFrequency !== undefined) {
    if (!IMPORT_FREQUENCIES.includes(p.importFrequency as ImportFrequency)) {
      throw new SettingsError(`"importFrequency" must be one of ${IMPORT_FREQUENCIES.join(', ')}`);
    }
    next.importFrequency = p.importFrequency as ImportFrequency;
  }
  if (p.notion !== undefined) {
    if (typeof p.notion !== 'object' || p.notion === null || Array.isArray(p.notion)) {
      throw new SettingsError('"notion" must be an object');
    }
    const n = p.notion as Record<string, unknown>;
    const unknownN = Object.keys(n).filter((k) => k !== 'booksDataSourceId' && k !== 'highlightsDataSourceId');
    if (unknownN.length > 0) throw new SettingsError(`unknown notion setting(s): ${unknownN.join(', ')}`);
    if (n.booksDataSourceId !== undefined) {
      next.notion.booksDataSourceId = notionId(n.booksDataSourceId, 'notion.booksDataSourceId');
    }
    if (n.highlightsDataSourceId !== undefined) {
      next.notion.highlightsDataSourceId = notionId(n.highlightsDataSourceId, 'notion.highlightsDataSourceId');
    }
  }
  return next;
}

/**
 * Settings stored in the state dir, changed from the web app.
 *
 * The service is the only writer of this file, so one store per path is
 * enough. `load` and `update` share one queue, so they never interleave.
 */
export class SettingsStore {
  private current: Settings = structuredClone(DEFAULT_SETTINGS);
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly path = join(stateDir(), 'settings.json')) {}

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  load(): Promise<Settings> {
    return this.enqueue(async () => {
      this.current = mergeSettings(DEFAULT_SETTINGS, await readJsonIfExists(this.path));
      return this.get();
    });
  }

  get(): Settings {
    return structuredClone(this.current);
  }

  /** Validate and save a partial update on top of the latest result. */
  update(patch: unknown): Promise<Settings> {
    return this.enqueue(async () => {
      const next = mergeSettings(this.current, patch);
      await writeJsonAtomic(this.path, next);
      this.current = next;
      return this.get();
    });
  }
}
