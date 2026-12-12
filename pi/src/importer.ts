import type { HistoryEntry, ImportEntry } from '@marginalia/shared';
import type { HistoryStore } from './history.js';
import type { KindleBook, KindleHighlight } from './kindle/types.js';

/** What a read of Kindle gives back. */
export interface KindleSnapshot {
  books: KindleBook[];
  highlights: KindleHighlight[];
  /** For each book read all the way to the end, the Highlight IDs seen. */
  fullyRead: Map<string, Set<string>>;
}

/** Reads Kindle. Implemented with the browser; replaced in tests. */
export interface KindleReader {
  read(signal: AbortSignal): Promise<KindleSnapshot>;
}

/** Writes to Notion. */
export interface NotionWriter {
  /** Must stop between requests once `signal` is aborted. */
  write(snapshot: KindleSnapshot, signal: AbortSignal): Promise<{ added: number; updated: number; archived: number }>;
}

export type ImportTrigger = 'auto' | 'manual';

export type ImportState =
  | { running: false }
  | { running: true; trigger: ImportTrigger; startedAt: string };

export class ImportBusyError extends Error {
  override name = 'ImportBusyError';
  constructor() {
    super('An import is already running');
  }
}

/**
 * A short, safe reason to show and store. Only errors that opt in with a `userMessage`
 * are shown as written; anything else becomes a fixed sentence, because it may
 * contain page text, URLs with tokens, or highlight text. The details go to the service log.
 */
export class ImportFailure extends Error {
  override name = 'ImportFailure';
  constructor(readonly userMessage: string, options?: { cause?: unknown }) {
    super(userMessage, options);
  }
}

export function safeReason(err: unknown): string {
  if (err instanceof ImportFailure) return err.userMessage;
  // Nothing from the error itself: its name and message can be set to anything.
  return 'Unexpected error. See the service log.';
}

export interface ImporterOptions {
  reader: KindleReader;
  writer: NotionWriter;
  history: HistoryStore;
  now?: () => number;
  /** Stops an import that hangs. */
  timeoutMs?: number;
  /** Where unexpected details go. Never to history or the API. */
  log?: (message: string, err: unknown) => void;
}

/**
 * Runs imports one at a time. A second request while one is running is refused
 * (so "import now" during an automatic import does not double up), and every
 * attempt, good or bad, is written to the history.
 */
export class Importer {
  private state: ImportState = { running: false };
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private idle: Promise<void> = Promise.resolve();
  private current: AbortController | undefined;

  constructor(private readonly opts: ImporterOptions) {
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? 30 * 60_000;
  }

  status(): ImportState {
    return this.state.running ? { ...this.state } : { running: false };
  }

  /** Resolves when no import is running. Used to wait before an update restarts the service. */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  /** Stop the running import, if any. */
  cancel(): void {
    this.current?.abort();
  }

  /**
   * Run an import now. Throws ImportBusyError if one is running. Otherwise
   * resolves with the history entry, also when the import failed (ok: false).
   */
  async run(trigger: ImportTrigger): Promise<ImportEntry> {
    if (this.state.running) throw new ImportBusyError();
    this.state = { running: true, trigger, startedAt: new Date(this.now()).toISOString() };
    let release!: () => void;
    this.idle = new Promise<void>((r) => (release = r));
    const controller = new AbortController();
    this.current = controller;
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let result: Omit<ImportEntry, 'id' | 'at'>;
      try {
        const snapshot = await this.opts.reader.read(controller.signal);
        if (controller.signal.aborted) throw new ImportFailure('The import was stopped or took too long.');
        const counts = await this.opts.writer.write(snapshot, controller.signal);
        result = { kind: 'import', trigger, ok: true, ...counts };
      } catch (err) {
        if (!(err instanceof ImportFailure)) this.opts.log?.('import failed', err);
        const reason = controller.signal.aborted ? 'The import was stopped or took too long.' : safeReason(err);
        result = { kind: 'import', trigger, ok: false, added: 0, updated: 0, archived: 0, error: reason };
      }
      return (await this.opts.history.add(result)) as HistoryEntry as ImportEntry;
    } finally {
      clearTimeout(timer);
      this.current = undefined;
      this.state = { running: false };
      release();
    }
  }
}
