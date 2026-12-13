import { describe, expect, it } from 'vitest';
import { DAILY_HOUR, isQuietHour, nextRun } from './schedule.js';

/** A JST wall-clock time as epoch ms. */
const jst = (s: string) => Date.parse(`2026-12-${s}:00+09:00`);

describe('isQuietHour', () => {
  it.each([
    ['12T01:59', false],
    ['12T02:00', true],
    ['12T06:59', true],
    ['12T07:00', false],
    ['12T23:30', false],
  ])('%s -> %s', (t, quiet) => expect(isQuietHour(jst(t))).toBe(quiet));
});

describe('nextRun', () => {
  it('is never when off', () => {
    expect(nextRun(jst('12T10:00'), 'off', undefined)).toEqual({ at: undefined, reason: 'off' });
  });

  it('waits for the next :00 when it never ran', () => {
    expect(nextRun(jst('12T10:20'), 'hourly', undefined)).toEqual({ at: jst('12T11:00'), reason: 'interval' });
  });

  it('runs on the hour after the last automatic attempt', () => {
    expect(nextRun(jst('12T10:20'), 'hourly', jst('12T10:00'))).toEqual({ at: jst('12T11:00'), reason: 'interval' });
    // A run that finished a few minutes late still lands on the next :00.
    expect(nextRun(jst('12T10:08'), 'hourly', jst('12T10:05'))).toEqual({ at: jst('12T11:00'), reason: 'interval' });
  });

  it('every6h runs at 00/06/12/18 JST', () => {
    expect(nextRun(jst('12T10:20'), 'every6h', jst('12T10:00'))).toEqual({ at: jst('12T12:00'), reason: 'interval' });
    expect(nextRun(jst('12T18:20'), 'every6h', jst('12T18:00'))).toEqual({ at: jst('13T00:00'), reason: 'interval' });
  });

  it('runs at once when a slot was missed', () => {
    expect(nextRun(jst('12T13:00'), 'hourly', jst('12T10:00'))).toEqual({ at: jst('12T13:00'), reason: 'overdue' });
  });

  it('moves a run that falls in the quiet hours to 07:00', () => {
    expect(nextRun(jst('12T01:30'), 'hourly', jst('12T01:00'))).toEqual({ at: jst('12T07:00'), reason: 'after-quiet-hours' });
    expect(nextRun(jst('12T01:00'), 'every6h', jst('12T00:00'))).toEqual({ at: jst('12T07:00'), reason: 'after-quiet-hours' });
  });

  it('does not run while it is quiet, even when overdue', () => {
    expect(nextRun(jst('12T03:00'), 'hourly', jst('12T00:00')).at).toBe(jst('12T07:00'));
  });

  it('waits for the daily hour', () => {
    expect(DAILY_HOUR).toBe(7);
    expect(nextRun(jst('12T10:00'), 'daily', jst('12T07:00'))).toEqual({ at: jst('13T07:00'), reason: 'daily' });
    expect(nextRun(jst('12T05:00'), 'daily', jst('11T07:00'))).toEqual({ at: jst('12T07:00'), reason: 'daily' });
  });

  it('runs a missed daily import when the service was off', () => {
    expect(nextRun(jst('12T15:00'), 'daily', jst('10T07:00'))).toEqual({ at: jst('12T15:00'), reason: 'overdue' });
  });

  it('runs the very first daily import right away, so the owner sees it work', () => {
    expect(nextRun(jst('12T15:00'), 'daily', undefined).at).toBe(jst('12T15:00'));
  });

  it('counts a failed automatic attempt as an attempt', () => {
    expect(nextRun(jst('12T10:05'), 'hourly', jst('12T10:00')).at).toBe(jst('12T11:00'));
  });

  it('works across a UTC date change', () => {
    // 2026-12-12 20:00 UTC is 05:00 JST on the 13th: quiet.
    const now = Date.parse('2026-12-12T20:00:00Z');
    expect(nextRun(now, 'hourly', undefined).at).toBe(jst('13T07:00'));
  });
});
