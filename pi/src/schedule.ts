import type { ImportFrequency } from '@tomeru/shared';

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

/** Automatic runs start on the hour, on a grid aligned to midnight JST (so every6h = 00/06/12/18). */
const INTERVAL: Record<Exclude<ImportFrequency, 'off' | 'daily'>, number> = {
  hourly: HOUR,
  every6h: 6 * HOUR,
};

/** The first grid point (:00 JST) strictly after `ms`. */
function nextSlot(ms: number, interval: number): number {
  const jst = ms + JST_OFFSET;
  return (Math.floor(jst / interval) + 1) * interval - JST_OFFSET;
}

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
 * - `hourly` / `every6h`: the next :00 (JST) after the last AUTOMATIC attempt (success or
 *   failure, so a broken login is not hammered). If that moment has already passed (service
 *   was down), it is overdue and runs now. A slot in the quiet hours moves to 07:00.
 * - `daily`: the next DAILY_HOUR JST, with the same overdue rule.
 *
 * `lastAutoAttemptAt` is the time of the last AUTOMATIC import, in epoch ms. Manual imports
 * must not be passed: they never shift or skip the automatic schedule.
 */
export function nextRun(now: number, frequency: ImportFrequency, lastAutoAttemptAt: number | undefined): NextRun {
  if (frequency === 'off') return { at: undefined, reason: 'off' };

  if (frequency === 'daily') {
    const scheduled = nextDaily(lastAutoAttemptAt ?? now - DAY);
    if (scheduled <= now) return { at: afterQuiet(now), reason: 'overdue' };
    return { at: scheduled, reason: 'daily' };
  }

  const slot = nextSlot(lastAutoAttemptAt ?? now, INTERVAL[frequency]);
  const overdue = slot <= now;
  const at = overdue ? now : slot;
  const moved = afterQuiet(at);
  if (moved !== at) return { at: moved, reason: 'after-quiet-hours' };
  return { at, reason: overdue ? 'overdue' : 'interval' };
}
