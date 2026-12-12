import { describe, expect, it } from 'vitest';
import type { KindleBook, KindleHighlight } from '../kindle/types.js';
import { archiveMissing } from './archive.js';
import { FakeNotion } from './fake.js';
import { readCheckbox } from './props.js';
import { syncToNotion } from './sync.js';

const T = { booksDataSourceId: 'B', highlightsDataSourceId: 'H' };
const book = (asin: string): KindleBook => ({ asin, title: `Book ${asin}` });
const hl = (id: string, asin = 'A1'): KindleHighlight => ({ id, asin, text: `t ${id}` });
const ids = (...xs: string[]) => new Set(xs);

async function seeded(highlights: KindleHighlight[], books = [book('A1'), book('A2')]) {
  const n = new FakeNotion('B', 'H');
  await syncToNotion(n.client, T, books, highlights);
  return n;
}
const archivedIds = (n: FakeNotion) =>
  n.sources
    .get('H')!
    .filter((p) => readCheckbox(p.properties['Archived?']))
    .map((p) => p.properties['Highlight ID']!.rich_text![0]!.plain_text);

describe('archiveMissing', () => {
  it('archives only the highlight that is gone, and does not delete it', async () => {
    const n = await seeded([hl('h1'), hl('h2'), hl('h3')]);
    const r = await archiveMissing(n.client, T, new Map([['A1', ids('h1', 'h3')]]));
    expect(r.archived).toBe(1);
    expect(archivedIds(n)).toEqual(['h2']);
    expect(n.sources.get('H')).toHaveLength(3);
  });

  it('does nothing the second time', async () => {
    const n = await seeded([hl('h1'), hl('h2'), hl('h3')]);
    await archiveMissing(n.client, T, new Map([['A1', ids('h1', 'h3')]]));
    const before = n.writes();
    const r = await archiveMissing(n.client, T, new Map([['A1', ids('h1', 'h3')]]));
    expect(r.archived).toBe(0);
    expect(n.writes()).toBe(before);
  });

  it('leaves a book alone when it was not read to the end', async () => {
    const n = await seeded([hl('h1'), hl('h2', 'A2')]);
    await archiveMissing(n.client, T, new Map([['A1', ids('h1')]]));
    expect(archivedIds(n)).toEqual([]);
  });

  it('does nothing without a fully read book', async () => {
    const n = await seeded([hl('h1')]);
    n.log.length = 0;
    await archiveMissing(n.client, T, new Map());
    expect(n.log).toEqual([]);
  });

  it('never touches hand-entered highlights', async () => {
    const n = await seeded([hl('h1')]);
    const book1 = n.sources.get('B')![0]!;
    n.addRow('H', { Text: { title: [{ text: { content: 'mine' } }] }, Book: { relation: [{ id: book1.id }] } });
    await archiveMissing(n.client, T, new Map([['A1', ids('h1')]]));
    expect(n.log.filter((l) => l.method === 'PATCH')).toEqual([]);
  });

  it('does not touch highlights linked to a hand-made book', async () => {
    const n = await seeded([hl('h1')]);
    const manual = n.addRow('B', { Title: { title: [{ text: { content: 'Paper' } }] } });
    n.sources.get('H')![0]!.properties.Book = { type: 'relation', relation: [{ id: manual.id }] };
    await archiveMissing(n.client, T, new Map([['A1', ids()]]));
    expect(archivedIds(n)).toEqual([]);
  });

  it('refuses to archive most of a book at once, unless forced', async () => {
    const n = await seeded(['h1', 'h2', 'h3', 'h4', 'h5'].map((i) => hl(i)));
    const r = await archiveMissing(n.client, T, new Map([['A1', ids('h1')]]));
    expect(r).toEqual({ archived: 0, suspicious: ['A1'] });
    expect(archivedIds(n)).toEqual([]);
    const forced = await archiveMissing(n.client, T, new Map([['A1', ids('h1')]]), { force: true });
    expect(forced.archived).toBe(4);
  });

  it('archives all of a small book', async () => {
    const n = await seeded([hl('h1'), hl('h2')]);
    expect((await archiveMissing(n.client, T, new Map([['A1', ids()]]))).archived).toBe(2);
  });

  it('brings a highlight back when it returns', async () => {
    const n = await seeded([hl('h1'), hl('h2')]);
    await archiveMissing(n.client, T, new Map([['A1', ids('h1')]]));
    expect(archivedIds(n)).toEqual(['h2']);
    await syncToNotion(n.client, T, [book('A1')], [hl('h1'), hl('h2')]);
    expect(archivedIds(n)).toEqual([]);
  });

  it('does not archive 3 of 4 when the read looks wrong', async () => {
    const n = await seeded(['h1', 'h2', 'h3', 'h4'].map((i) => hl(i)));
    const r = await archiveMissing(n.client, T, new Map([['A1', ids('h1')]]));
    expect(r.suspicious).toEqual(['A1']);
    expect(archivedIds(n)).toEqual([]);
  });

  it('does not let several small books add up to a bad batch', async () => {
    const n = await seeded([hl('a1'), hl('a2'), hl('b1', 'A2'), hl('b2', 'A2')]);
    const r = await archiveMissing(n.client, T, new Map([['A1', ids()], ['A2', ids()]]));
    expect(r.archived).toBe(0);
    expect(r.suspicious.sort()).toEqual(['A1', 'A2']);
  });

  it('does not archive a highlight that Kindle returned under another book', async () => {
    const n = await seeded([hl('h1'), hl('h2')]);
    const r = await archiveMissing(n.client, T, new Map([['A1', ids('h1')], ['A2', ids('h2')]]));
    expect(r.archived).toBe(0);
  });

  it('ignores a highlight linked to more than one book', async () => {
    const n = await seeded([hl('h1'), hl('h2')]);
    const manual = n.addRow('B', { Title: { title: [{ text: { content: 'Paper' } }] } });
    const p = n.sources.get('H')![0]!;
    p.properties.Book = { type: 'relation', relation: [...p.properties.Book!.relation!, { id: manual.id }] };
    await archiveMissing(n.client, T, new Map([['A1', ids('h2')]]));
    expect(archivedIds(n)).toEqual([]);
  });

  it('writes nothing when the scan cannot be completed', async () => {
    const n = await seeded([hl('h1'), hl('h2')]);
    const real = n.client.request.bind(n.client) as (...a: unknown[]) => Promise<any>;
    const broken = {
      request: async (m: string, p: string, b?: unknown, o?: unknown) => {
        const r = await real(m, p, b, o);
        return p.endsWith('/query') && p.includes('/H/') ? { ...r, has_more: true, next_cursor: null } : r;
      },
    };
    await expect(archiveMissing(broken as never, T, new Map([['A1', ids()]]))).rejects.toThrow(/cursor/);
    expect(n.log.filter((l) => l.method === 'PATCH')).toEqual([]);
  });

  it('runs after a sync that is already running', async () => {
    const n = await seeded([hl('h1'), hl('h2')]);
    await Promise.all([
      syncToNotion(n.client, T, [book('A1')], [hl('h1'), hl('h2')]),
      archiveMissing(n.client, T, new Map([['A1', ids('h1', 'h2')]])),
    ]);
    expect(archivedIds(n)).toEqual([]);
  });
});
