import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { HistoryEntry, ImportEntry, UpdateEntry } from '@tomeru/shared';
import { readJsonIfExists, writeJsonAtomic } from './fsutil.js';
import { stateDir } from './paths.js';

export const RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;
/** A safety net far above the expected ~2,000 entries. */
const MAX_ENTRIES = 20_000;
const MAX_ERROR_LENGTH = 300;

type NewEntry =
  | Omit<ImportEntry, 'id' | 'at'>
  | Omit<UpdateEntry, 'id' | 'at'>;

function isEntry(v: unknown): v is HistoryEntry {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.at === 'string' &&
    !Number.isNaN(Date.parse(e.at)) &&
    typeof e.ok === 'boolean' &&
    (e.kind === 'import' || e.kind === 'update')
  );
}

/** Keep a short, one-line reason. The caller must not pass secrets or highlight text. */
function cleanError(error: string | undefined): string | undefined {
  if (error === undefined) return undefined;
  const oneLine = error.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_ERROR_LENGTH ? `${oneLine.slice(0, MAX_ERROR_LENGTH - 1)}…` : oneLine;
}

/**
 * The import and update history, kept on the Pi for 90 days. Entries are
 * newest-first when listed. Writes run one at a time. The service is the
 * only writer of the file: do not open two stores on the same path.
 */
export class HistoryStore {
  private entries: HistoryEntry[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly path = join(stateDir(), 'history.json'),
    private readonly now: () => number = Date.now,
  ) {}

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Read the file. Entries that do not look right are dropped, not fatal. */
  load(): Promise<void> {
    return this.enqueue(async () => {
      const raw = await readJsonIfExists(this.path);
      const loaded = (Array.isArray(raw) ? raw.filter(isEntry) : []).map(
        // Compare and sort times as instants, whatever offset the file used.
        (e) => ({ ...e, at: new Date(e.at).toISOString() }) as HistoryEntry,
      );
      this.entries = this.prune(loaded);
      if (Array.isArray(raw) && this.entries.length !== raw.length) await writeJsonAtomic(this.path, this.entries);
    });
  }

  private prune(entries: HistoryEntry[]): HistoryEntry[] {
    const cutoff = this.now() - RETENTION_DAYS * DAY_MS;
    const kept = entries.filter((e) => Date.parse(e.at) >= cutoff);
    kept.sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1));
    return kept.slice(0, MAX_ENTRIES);
  }

  /** Entries still inside the 90 days, newest first. Checked on every read, so an idle service never shows old ones. */
  private current(): HistoryEntry[] {
    const cutoff = this.now() - RETENTION_DAYS * DAY_MS;
    return this.entries.filter((e) => Date.parse(e.at) >= cutoff);
  }

  /** Record something that happened now. Older than 90 days is dropped on the way. */
  add(entry: NewEntry): Promise<HistoryEntry> {
    return this.enqueue(async () => {
      // Strictly later than the newest entry, so order never depends on the random part of the id.
      const newest = this.entries[0] ? Date.parse(this.entries[0].at) : -Infinity;
      const at = new Date(Math.max(this.now(), newest + 1)).toISOString();
      const full = {
        ...entry,
        error: cleanError(entry.error),
        at,
        // Time first, so IDs sort the same as time; random tail keeps them unique.
        id: `${at}-${randomBytes(4).toString('hex')}`,
      } as HistoryEntry;
      if (full.error === undefined) delete full.error;
      const next = this.prune([full, ...this.entries]);
      await writeJsonAtomic(this.path, next);
      this.entries = next;
      return full;
    });
  }

  /** Newest first. `before` is the id of the last entry seen, for "load more". */
  list(options: { limit?: number; before?: string } = {}): { entries: HistoryEntry[]; hasMore: boolean } {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 5), 1), 500);
    const all = this.current();
    let start = 0;
    if (options.before !== undefined) {
      const i = all.findIndex((e) => e.id === options.before);
      start = i === -1 ? all.length : i + 1;
    }
    const slice = all.slice(start, start + limit);
    return { entries: structuredClone(slice), hasMore: start + limit < all.length };
  }

  /** The newest import, for the status page. */
  lastImport(): ImportEntry | undefined {
    const e = this.current().find((x): x is ImportEntry => x.kind === 'import');
    return e ? structuredClone(e) : undefined;
  }

  /** The newest automatic import. Manual ones are ignored so they never move the schedule. */
  lastAutoImport(): ImportEntry | undefined {
    const e = this.current().find((x): x is ImportEntry => x.kind === 'import' && x.trigger === 'auto');
    return e ? structuredClone(e) : undefined;
  }

  /** The newest import that worked. */
  lastSuccessfulImport(): ImportEntry | undefined {
    const e = this.current().find((x): x is ImportEntry => x.kind === 'import' && x.ok);
    return e ? structuredClone(e) : undefined;
  }
}
