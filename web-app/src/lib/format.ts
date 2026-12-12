import type { HistoryEntry, ImportFrequency, NextImportReason } from '@marginalia/shared';

export const FREQ_LABEL: Record<ImportFrequency, string> = {
  hourly: '1 時間ごと',
  every6h: '6 時間ごと',
  daily: '1 日 1 回',
  off: '自動で取り込まない',
};

const pad = (n: number) => String(n).padStart(2, '0');
export const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 0 = today, 1 = yesterday … */
export function daysAgo(iso: string, now: Date): number {
  return Math.round((dayStart(now) - dayStart(new Date(iso))) / 86_400_000);
}

export function dayLabel(iso: string, now: Date): string {
  const n = daysAgo(iso, now);
  if (n === 0) return '今日';
  if (n === 1) return '昨日';
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** "今日 15:00", "昨日 21:40", "12/10 04:31". */
export function whenLabel(iso: string, now: Date): string {
  return `${dayLabel(iso, now)} ${hhmm(new Date(iso))}`;
}

export interface HistoryGroup {
  label: string;
  entries: HistoryEntry[];
}

/** Entries are newest first. Groups keep that order. */
export function groupByDay(entries: readonly HistoryEntry[], now: Date): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const e of entries) {
    const label = dayLabel(e.at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.entries.push(e);
    else groups.push({ label, entries: [e] });
  }
  return groups;
}

export function nextLabel(at: string | null, reason: NextImportReason, now: Date): string {
  if (reason === 'off' || at === null) return '—';
  return whenLabel(at, now);
}

/** Overall state for the status page. */
export type Health = { cls: 'ok' | 'warn' | 'idle'; label: string; sub: string };

export function healthOf(s: {
  next: { reason: NextImportReason };
  lastImport: HistoryEntry | null;
  amazon: 'unknown' | 'signed_in' | 'needs_login';
}, now: Date): Health {
  if (s.amazon === 'needs_login') return { cls: 'warn', label: '止まっています', sub: 'Amazon に入り直すまで取り込めません' };
  if (s.next.reason === 'off') return { cls: 'idle', label: '自動取り込みオフ', sub: '「今すぐ取り込む」で取り込めます' };
  if (s.lastImport && !s.lastImport.ok) return { cls: 'warn', label: '前回は失敗しました', sub: s.lastImport.error ?? '履歴を見てください' };
  const h = now.getHours();
  if (h >= 2 && h < 7) return { cls: 'idle', label: '深夜の停止中', sub: '2:00〜7:00 は自動では取り込みません' };
  return { cls: 'ok', label: '正常', sub: '自動で取り込んでいます' };
}

/** Same rule as the Pi: a DB id is 32 hex digits, with or without dashes. */
export function isNotionId(s: string): boolean {
  return /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(s.trim());
}
