import { describe, expect, it } from 'vitest';
import type { KindleBook, KindleHighlight } from '../kindle/types.js';
import { FakeNotion } from './fake.js';
import { readText } from './props.js';
import { SyncInputError, syncToNotion } from './sync.js';

const T = { booksDataSourceId: 'B', highlightsDataSourceId: 'H' };
const book = (asin: string, extra: Partial<KindleBook> = {}): KindleBook => ({ asin, title: `Book ${asin}`, author: 'A', ...extra });
const hl = (id: string, asin = 'A1', extra: Partial<KindleHighlight> = {}): KindleHighlight => ({
  id,
  asin,
  text: `text ${id}`,
  location: 10,
  color: 'yellow',
  ...extra,
});

describe('syncToNotion', () => {
  it('creates books and highlights, linked to their book', async () => {
    const n = new FakeNotion('B', 'H');
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1'), hl('h2')]);
    expect(r).toMatchObject({ booksAdded: 1, highlightsAdded: 2, skipped: [] });
    const bookPage = n.sources.get('B')![0]!;
    const rows = n.sources.get('H')!;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.properties.Book!.relation).toEqual([{ id: bookPage.id }]);
    expect(readText(rows[0]!.properties['Highlight ID'])).toBe('h1');
  });

  it('writes nothing the second time with the same input', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1', { coverUrl: 'https://x/c.jpg' })], [hl('h1', 'A1', { note: 'n', page: 3 })]);
    const before = n.writes();
    const r = await syncToNotion(n.client, T, [book('A1', { coverUrl: 'https://x/c.jpg' })], [hl('h1', 'A1', { note: 'n', page: 3 })]);
    expect(n.writes()).toBe(before);
    expect(r).toMatchObject({ booksAdded: 0, booksUpdated: 0, highlightsAdded: 0, highlightsUpdated: 0 });
  });

  it('updates only the highlight whose note changed', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1')], [hl('h1'), hl('h2')]);
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'A1', { note: 'new' }), hl('h2')]);
    expect(r).toMatchObject({ highlightsUpdated: 1, highlightsAdded: 0 });
    expect(readText(n.sources.get('H')![0]!.properties.Note)).toBe('new');
  });

  it('clears a note and a color that were removed in Kindle', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'A1', { note: 'n' })]);
    await syncToNotion(n.client, T, [book('A1')], [{ id: 'h1', asin: 'A1', text: 'text h1' }]);
    const p = n.sources.get('H')![0]!.properties;
    expect(readText(p.Note)).toBe('');
    expect(p.Color!.select).toBeNull();
    expect(p.Location!.number).toBeNull();
  });

  it('never touches rows entered by hand', async () => {
    const n = new FakeNotion('B', 'H');
    n.addRow('B', { Title: { title: [{ text: { content: 'Paper book' } }] }, ISBN: { rich_text: [{ text: { content: '978' } }] } });
    const mine = n.addRow('H', { Text: { title: [{ text: { content: 'My quote' } }] }, Page: { number: 12 } });
    await syncToNotion(n.client, T, [book('A1')], [hl('h1')]);
    await syncToNotion(n.client, T, [book('A1')], [hl('h1')]);
    expect(n.log.filter((l) => l.method === 'PATCH')).toEqual([]);
    expect(n.sources.get('H')![0]).toBe(mine);
    expect(readText(mine.properties.Text)).toBe('My quote');
  });

  it('un-archives a highlight that is back in Kindle', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1')], [hl('h1')]);
    n.sources.get('H')![0]!.properties['Archived?'] = { type: 'checkbox', checkbox: true };
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1')]);
    expect(r.highlightsUpdated).toBe(1);
    expect(n.sources.get('H')![0]!.properties['Archived?']!.checkbox).toBe(false);
  });

  it('attaches highlights to a book already in Notion that is not in this input', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1')], []);
    const r = await syncToNotion(n.client, T, [], [hl('h9')]);
    expect(r.highlightsAdded).toBe(1);
    expect(r.skipped).toEqual([]);
  });

  it('skips a highlight whose book is unknown, and says so', async () => {
    const n = new FakeNotion('B', 'H');
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'ZZZ')]);
    expect(r.skipped).toEqual(['highlight h1: unknown book ZZZ']);
    expect(n.sources.get('H')).toHaveLength(0);
  });

  it('reports duplicates and uses only the first', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1')], [hl('h1')]);
    n.addRow('H', { Text: { title: [{ text: { content: 'dup' } }] }, 'Highlight ID': { rich_text: [{ text: { content: 'h1' } }] } });
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1')]);
    expect(r.duplicates).toEqual(['Highlight ID h1']);
  });

  it('splits long text, keeps it intact, and does not rewrite it again', async () => {
    const n = new FakeNotion('B', 'H');
    const long = 'あ😀'.repeat(1500); // 3000 characters
    await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'A1', { text: long })]);
    const created = n.log.find((l) => l.method === 'POST' && l.path === '/v1/pages' && l.body.parent.data_source_id === 'H')!;
    const parts = created.body.properties.Text.title as Array<{ text: { content: string } }>;
    expect(parts.length).toBe(2);
    expect(parts.every((p) => Array.from(p.text.content).length <= 2000)).toBe(true);
    expect(parts.map((p) => p.text.content).join('')).toBe(long);
    const before = n.writes();
    await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'A1', { text: long })]);
    expect(n.writes()).toBe(before);
  });

  it('creates no duplicates when a run stops part way and is run again', async () => {
    const n = new FakeNotion('B', 'H');
    n.failNext = { match: /POST \/v1\/pages/, error: new Error('lost connection') };
    // The first write (the book) fails.
    await expect(syncToNotion(n.client, T, [book('A1')], [hl('h1')])).rejects.toThrow('lost connection');
    await syncToNotion(n.client, T, [book('A1')], [hl('h1'), hl('h2')]);
    await syncToNotion(n.client, T, [book('A1')], [hl('h1'), hl('h2')]);
    expect(n.sources.get('B')).toHaveLength(1);
    expect(n.sources.get('H')).toHaveLength(2);
  });

  it('reads every page of a large data source', async () => {
    const n = new FakeNotion('B', 'H');
    const many = Array.from({ length: 250 }, (_, i) => hl(`h${i}`));
    await syncToNotion(n.client, T, [book('A1')], many);
    const r = await syncToNotion(n.client, T, [book('A1')], many);
    expect(r.highlightsAdded).toBe(0);
    expect(n.sources.get('H')).toHaveLength(250);
  });

  it('sends writes that create pages without automatic replay', async () => {
    const n = new FakeNotion('B', 'H');
    const seen: unknown[] = [];
    const orig = n.client.request.bind(n.client) as (...a: unknown[]) => Promise<unknown>;
    const spy = { request: (m: string, p: string, b?: unknown, o?: unknown) => (m === 'POST' && p === '/v1/pages' ? (seen.push(o), orig(m, p, b, o)) : orig(m, p, b, o)) };
    await syncToNotion(spy as never, T, [book('A1')], [hl('h1')]);
    expect(seen.length).toBe(2);
    expect(seen.every((o) => !(o as { idempotent?: boolean } | undefined)?.idempotent)).toBe(true);
  });

  it('creates one row when the input repeats an ID', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1'), book('A1')], [hl('h1'), hl('h1')]);
    expect(n.sources.get('B')).toHaveLength(1);
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it.each([
    [[book('')], []],
    [[book('A1')], [hl('')]],
    [[book('A1')], [hl(' h1 ')]],
    [[book('A1')], [hl('x'.repeat(2001))]],
  ])('rejects an ID that would not match next time, before any write', async (books, highlights) => {
    const n = new FakeNotion('B', 'H');
    await expect(syncToNotion(n.client, T, books, highlights)).rejects.toBeInstanceOf(SyncInputError);
    expect(n.log).toEqual([]);
  });

  it('skips text it cannot store instead of cutting it', async () => {
    const n = new FakeNotion('B', 'H');
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'A1', { text: 'x'.repeat(200_001) }), hl('h2')]);
    expect(r.skipped).toEqual(['highlight h1: too long']);
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it('skips a request body that is too big for Notion', async () => {
    const n = new FakeNotion('B', 'H');
    const big = 'あ'.repeat(150_000); // 450 KB in UTF-8, within the character limit
    const r = await syncToNotion(n.client, T, [book('A1')], [hl('h1', 'A1', { text: big })]);
    expect(r.skipped).toEqual(['highlight h1: too large']);
  });

  it('patches only what changed and leaves a manual book link alone', async () => {
    const n = new FakeNotion('B', 'H');
    await syncToNotion(n.client, T, [book('A1', { coverUrl: 'https://x/c.jpg' })], [hl('h1')]);
    const manual = n.addRow('B', { Title: { title: [{ text: { content: 'Paper' } }] } });
    n.sources.get('H')![0]!.properties.Book = { type: 'relation', relation: [{ id: manual.id }] };
    n.sources.get('B')![0]!.properties.Title = { type: 'title', title: [{ plain_text: 'Old title' }] };
    await syncToNotion(n.client, T, [book('A1', { coverUrl: 'https://x/c.jpg', title: 'Book A1' })], [hl('h1', 'A1', { note: 'n' })]);
    const patches = n.log.filter((l) => l.method === 'PATCH');
    const bookPatch = patches.find((p) => 'Title' in p.body.properties)!;
    expect(Object.keys(bookPatch.body.properties)).toEqual(['Title']);
    const hlPatch = patches.find((p) => 'Note' in p.body.properties)!;
    expect(Object.keys(hlPatch.body.properties)).toEqual(['Note']);
    expect(n.sources.get('H')![0]!.properties.Book!.relation).toEqual([{ id: manual.id }]);
  });

  it('keeps two overlapping runs from creating the same row twice', async () => {
    const n = new FakeNotion('B', 'H');
    await Promise.all([
      syncToNotion(n.client, T, [book('A1')], [hl('h1')]),
      syncToNotion(n.client, T, [book('A1')], [hl('h1')]),
    ]);
    expect(n.sources.get('B')).toHaveLength(1);
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it('stops writing when it is aborted', async () => {
    const n = new FakeNotion('B', 'H');
    const ac = new AbortController();
    const real = n.client.request.bind(n.client) as (...a: unknown[]) => Promise<unknown>;
    let posts = 0;
    const counting = { request: (m: string, p: string, b?: unknown, o?: unknown) => (p === '/v1/pages' && ++posts === 2 && ac.abort(), real(m, p, b, o)) };
    await expect(
      syncToNotion(counting as never, T, [book('A1')], [hl('h1'), hl('h2'), hl('h3'), hl('h4')], ac.signal),
    ).rejects.toThrow();
    expect(n.sources.get('H')!.length).toBeLessThan(4);
  });
});
