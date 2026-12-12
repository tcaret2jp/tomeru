import type { ImportFrequency } from '@marginalia/shared';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JST_OFFSET = 9 * HOUR;

/** No automatic imports from 02:00 up to (not including) 07:00 JST. */
export const QUIET_START_HOUR = 2;
export const QUIET_END_HOUR = 7;

/**
 * The hour of day (JST) for "once a day". PROVISIONAL: the owner has not decided yet
 * (task "1日1回のとき、何時に取り込むか決める。"). 7 is the first hour after the quiet hours.
 */
export const DAILY_HOUR = 7;

const INTERVAL: Record<Exclude<ImportFrequency, 'off' | 'daily'>, number> = {
  hourly: HOUR,
  every6h: 6 * HOUR,
};

/** Hour of day (0-23) in JST for an instant. */
function jstHour(ms: number): number {
  return Math.floor((((ms + JST_OFFSET) % DAY) + DAY) % DAY / HOUR);
}

export function isQuietHour(ms: number): boolean {
  const h = jstHour(ms);
  return h >= QUIET_START_HOUR && h < QUIET_END_HOUR;
}

/** The first instant at or after `ms` that is not in the quiet hours. */
function afterQuiet(ms: number): number {
  if (!isQuietHour(ms)) return ms;
  const jst = ms + JST_OFFSET;
  const startOfJstDay = jst - (((jst % DAY) + DAY) % DAY);
  return startOfJstDay + QUIET_END_HOUR * HOUR - JST_OFFSET;
}

/** The next DAILY_HOUR:00 JST strictly after `ms`. */
function nextDaily(ms: number): number {
  const jst = ms + JST_OFFSET;
  const startOfJstDay = jst - (((jst % DAY) + DAY) % DAY);
  let at = startOfJstDay + DAILY_HOUR * HOUR;
  if (at <= jst) at += DAY;
  return at - JST_OFFSET;
}

export interface NextRun {
  /** Epoch ms of the next automatic import, or undefined when automatic imports are off. */
  at: number | undefined;
  /** Why it is when it is: shown on the status page. */
  reason: 'off' | 'interval' | 'daily' | 'after-quiet-hours' | 'overdue';
}

/**
 * When the next automatic import should run.
 *
 * - `off`: never.
 * - `hourly` / `every6h`: one interval after the last attempt (success or failure, so a
 *   broken login is not hammered), or now if there was none; moved past the quiet hours.
 * - `daily`: the next DAILY_HOUR JST. If the last attempt is older than a day and now is
 *   not quiet, it is overdue and runs now.
 *
 * `lastAttemptAt` is the time of the last automatic or manual import, in epoch ms.
 */
export function nextRun(now: number, frequency: ImportFrequency, lastAttemptAt: number | undefined): NextRun {
  if (frequency === 'off') return { at: undefined, reason: 'off' };

  if (frequency === 'daily') {
    const scheduled = nextDaily(lastAttemptAt ?? now - DAY);
    if (scheduled <= now) return { at: afterQuiet(now), reason: 'overdue' };
    return { at: scheduled, reason: 'daily' };
  }

  const due = lastAttemptAt === undefined ? now : lastAttemptAt + INTERVAL[frequency];
  const at = Math.max(due, now);
  const moved = afterQuiet(at);
  if (moved !== at) return { at: moved, reason: 'after-quiet-hours' };
  return { at, reason: at === now && lastAttemptAt !== undefined ? 'overdue' : 'interval' };
}
