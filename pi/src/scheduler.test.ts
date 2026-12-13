import { describe, expect, it } from 'vitest';
import { ImportBusyError } from './importer.js';
import { Scheduler } from './scheduler.js';

function setup(opts: { frequency?: 'hourly' | 'daily' | 'off'; last?: number; now?: number; run?: (t: string) => Promise<unknown> } = {}) {
  const clock = { now: opts.now ?? Date.parse('2026-12-12T01:00:00Z') }; // 10:00 JST
  const timers: Array<{ fn: () => void; ms: number; id: number; cleared: boolean }> = [];
  const runs: string[] = [];
  const logs: unknown[] = [];
  let freq = opts.frequency ?? 'hourly';
  let last = opts.last;
  const s = new Scheduler({
    frequency: () => freq,
    lastAttemptAt: () => last,
    run: async (t) => {
      runs.push(t);
      await opts.run?.(t);
      last = clock.now;
    },
    now: () => clock.now,
    setTimer: (fn, ms) => {
      const t = { fn: () => ((t.cleared = true), fn()), ms, id: timers.length, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    log: (_m, e) => logs.push(e),
  });
  const live = () => timers.filter((t) => !t.cleared);
  return { s, timers, live, runs, logs, clock, setFreq: (f: typeof freq) => (freq = f) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('Scheduler', () => {
  it('runs an overdue import at once, then waits for the next one', async () => {
    const { s, live, runs, clock } = setup({ last: Date.parse('2026-12-11T20:00:00Z') });
    s.start();
    expect(live()[0]!.ms).toBe(0);
    live()[0]!.fn();
    await flush();
    expect(runs).toEqual(['auto']);
    expect(live().at(-1)!.ms).toBe(600_000); // next one is in an hour; it looks again every 10 minutes
    expect(s.next().at! - clock.now).toBe(3_600_000);
    expect(clock.now).toBe(Date.parse('2026-12-12T01:00:00Z'));
  });

  it('waits and checks again at least every 10 minutes', () => {
    const { s, live } = setup({ last: Date.parse('2026-12-12T01:00:00Z') });
    s.start();
    expect(live()[0]!.ms).toBe(600_000);
  });

  it('does not set a timer when automatic imports are off, and starts again after a change', () => {
    const { s, live, setFreq } = setup({ frequency: 'off' });
    s.start();
    expect(live()).toHaveLength(0);
    setFreq('hourly');
    s.reschedule();
    expect(live()).toHaveLength(1);
  });

  it('replaces the timer when it is rescheduled', () => {
    const { s, live } = setup();
    s.start();
    s.reschedule();
    s.reschedule();
    expect(live()).toHaveLength(1);
  });

  it('stays quiet during the quiet hours', async () => {
    const { s, live, runs } = setup({ now: Date.parse('2026-12-11T18:00:00Z') }); // 03:00 JST
    s.start();
    expect(live()[0]!.ms).toBe(600_000);
    live()[0]!.fn();
    await flush();
    expect(runs).toEqual([]);
  });

  it('does not run when it was stopped, and clears its timer', async () => {
    const { s, live, runs, timers } = setup({ last: Date.parse('2026-12-11T20:00:00Z') });
    s.start();
    const t = timers[0]!;
    s.stop();
    expect(live()).toHaveLength(0);
    t.fn();
    await flush();
    expect(runs).toEqual([]);
    s.reschedule();
    expect(live()).toHaveLength(0);
  });

  it('keeps going when a manual import is running', async () => {
    const { s, live, logs } = setup({
      last: Date.parse('2026-12-11T20:00:00Z'),
      run: async () => {
        throw new ImportBusyError();
      },
    });
    s.start();
    live()[0]!.fn();
    await flush();
    expect(logs).toEqual([]);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.ms).toBe(60_000); // not a zero-delay loop
  });

  it('does not start a second import when settings change during one', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { s, live, runs } = setup({ last: Date.parse('2026-12-11T20:00:00Z'), run: () => gate });
    s.start();
    live()[0]!.fn();
    await flush();
    s.reschedule();
    s.reschedule();
    expect(live()).toHaveLength(0);
    expect(runs).toEqual(['auto']);
    release();
    await flush();
    expect(live()).toHaveLength(1);
  });

  it('logs another failure and keeps going', async () => {
    const { s, live, logs } = setup({
      last: Date.parse('2026-12-11T20:00:00Z'),
      run: async () => {
        throw new Error('boom');
      },
    });
    s.start();
    live()[0]!.fn();
    await flush();
    expect(logs).toHaveLength(1);
    expect(live().length).toBeGreaterThan(0);
  });

  it('tells the status page when the next import is', () => {
    const { s } = setup({ last: Date.parse('2026-12-12T01:00:00Z') });
    expect(s.next()).toEqual({ at: Date.parse('2026-12-12T02:00:00Z'), reason: 'interval' });
  });
});
