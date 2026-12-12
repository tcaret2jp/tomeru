/** One thing the service did that the user may want to look back at. */
export type HistoryEntry = ImportEntry | UpdateEntry;

interface EntryBase {
  /** Unique, sortable (time-ordered). */
  id: string;
  /** ISO 8601, UTC. */
  at: string;
  ok: boolean;
  /** Why it failed. Never contains secrets or highlight text. */
  error?: string;
}

export interface ImportEntry extends EntryBase {
  kind: 'import';
  /** Started by the timer or by "import now". */
  trigger: 'auto' | 'manual';
  added: number;
  updated: number;
  archived: number;
}

export interface UpdateEntry extends EntryBase {
  kind: 'update';
  trigger: 'auto' | 'manual';
  from: string;
  to: string;
  /** The new version did not start, so the previous one was put back. */
  rolledBack: boolean;
}
