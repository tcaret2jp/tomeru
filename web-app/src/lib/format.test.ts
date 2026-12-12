import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from '@marginalia/shared';
import { dayLabel, groupByDay, healthOf, isNotionId, whenLabel } from './format.js';
import { normalizeBase as nb } from './api.js';

const now = new Date(2026, 11, 12, 16, 0);
const at = (d: number, h: number) => new Date(2026, 11, 12 - d, h, 0).toISOString();
const imp = (iso: string, ok = true): HistoryEntry => ({ id: iso, at: iso, kind: 'import', trigger: 'auto', ok, added: 0, updated: 0, archived: 0 });

describe('dates', () => {
  it('labels today, yesterday and older days', () => {
    expect(dayLabel(at(0, 9), now)).toBe('今日');
    expect(dayLabel(at(1, 23), now)).toBe('昨日');
    expect(dayLabel(at(2, 9), now)).toBe('12/10');
    expect(whenLabel(at(0, 15), now)).toBe('今日 15:00');
  });
  it('groups newest-first entries by day', () => {
    const g = groupByDay([imp(at(0, 15)), imp(at(0, 14)), imp(at(1, 20))], now);
    expect(g.map((x) => [x.label, x.entries.length])).toEqual([['今日', 2], ['昨日', 1]]);
  });
});

describe('health', () => {
  const base = { next: { reason: 'interval' as const }, lastImport: imp(at(0, 15)), amazon: 'signed_in' as const };
  it('is ok normally', () => expect(healthOf(base, now).cls).toBe('ok'));
  it('warns when Amazon needs a login', () => expect(healthOf({ ...base, amazon: 'needs_login' }, now).cls).toBe('warn'));
  it('is idle when automatic imports are off', () => expect(healthOf({ ...base, next: { reason: 'off' } }, now).cls).toBe('idle'));
  it('warns after a failed import', () => expect(healthOf({ ...base, lastImport: imp(at(0, 15), false) }, now).cls).toBe('warn'));
  it('is idle at night', () => expect(healthOf(base, new Date(2026, 11, 12, 3, 0)).cls).toBe('idle'));
});

describe('inputs', () => {
  it('accepts Notion ids', () => {
    expect(isNotionId('11111111-2222-4333-8444-555555555555')).toBe(true);
    expect(isNotionId('434fdf11aa0380b8a085000b782a9f8c')).toBe(true);
    expect(isNotionId('https://www.notion.so/x')).toBe(false);
  });
  it('accepts only a bare https origin for the Pi', () => {
    expect(nb(' https://pi.example.ts.net ')).toBe('https://pi.example.ts.net');
    for (const bad of ['http://pi.example.ts.net', 'https://pi.example.ts.net/x', 'https://u:p@pi.example.ts.net', 'https://pi.example.ts.net?a=1', 'pi', '']) {
      expect(nb(bad)).toBeUndefined();
    }
  });
});
