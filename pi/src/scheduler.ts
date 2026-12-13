import type { ImportFrequency } from '@tomeru/shared';
import { type ImportTrigger, ImportBusyError } from './importer.js';
import { nextRun, type NextRun } from './schedule.js';

export interface SchedulerDeps {
  frequency: () => ImportFrequency;
  /** Epoch ms of the last AUTOMATIC import attempt, good or bad. Manual imports are not counted. */
  lastAttemptAt: () => number | undefined;
  run: (trigger: ImportTrigger) => Promise<unknown>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  log?: (message: string, err?: unknown) => void;
}

/** Longest single wait. Re-checking now and then also catches the clock being set. */
const MAX_WAIT_MS = 10 * 60_000;
/** How long to wait before trying again when a manual import is running. */
const BUSY_RETRY_MS = 60_000;

/**
 * Starts automatic imports on time. It looks at the schedule again after every
 * import and whenever `reschedule()` is called (settings changed).
 */
export class Scheduler {
  private timer: unknown;
  private stopped = true;
  /** An automatic import started by this scheduler is in progress. */
  private ticking = false;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private readonly deps: SchedulerDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** What the status page shows. */
  next(): NextRun {
    return nextRun(this.now(), this.deps.frequency(), this.deps.lastAttemptAt());
  }

  start(): void {
    this.stopped = false;
    this.reschedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** Call after settings or history changed. */
  reschedule(): void {
    // While a run is in progress, tick() looks at the schedule again when it ends.
    if (this.stopped || this.ticking) return;
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    const { at } = this.next();
    if (at === undefined) return; // automatic imports are off
    const wait = Math.min(Math.max(at - this.now(), 0), MAX_WAIT_MS);
    this.timer = this.setTimer(() => void this.tick(), wait);
  }

  private async tick(): Promise<void> {
    this.timer = undefined;
    if (this.stopped) return;
    const { at } = this.next();
    if (at !== undefined && at <= this.now()) {
      this.ticking = true;
      try {
        await this.deps.run('auto');
      } catch (err) {
        if (err instanceof ImportBusyError) {
          // A manual import is doing the job. Look again in a minute instead of spinning.
          this.ticking = false;
          if (!this.stopped) this.timer = this.setTimer(() => void this.tick(), BUSY_RETRY_MS);
          return;
        }
        this.deps.log?.('automatic import could not start', err);
      } finally {
        this.ticking = false;
      }
    }
    this.reschedule();
  }
}
