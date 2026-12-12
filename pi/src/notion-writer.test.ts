import { describe, expect, it } from 'vitest';
import { ImportFailure } from './importer.js';
import { FakeNotion } from './notion/fake.js';
import { readCheckbox } from './notion/props.js';
import { createNotionWriter } from './notion-writer.js';

const T = { booksDataSourceId: 'B', highlightsDataSourceId: 'H' };
const snap = (ids: string[], seen: string[] = ids) => ({
  books: [{ asin: 'A1', title: 'Book' }],
  highlights: ids.map((id) => ({ id, asin: 'A1', text: `t ${id}` })),
  fullyRead: new Map([['A1', new Set(seen)]]),
});
const signal = () => new AbortController().signal;

describe('createNotionWriter', () => {
  it('adds, then marks what Kindle dropped, and reports counts', async () => {
    const n = new FakeNotion('B', 'H');
    const w = createNotionWriter(n.client, () => T);
    expect(await w.write(snap(['h1', 'h2']), signal())).toEqual({ added: 3, updated: 0, archived: 0 });
    expect(await w.write(snap(['h1', 'h2'], ['h1']), signal())).toEqual({ added: 0, updated: 0, archived: 1 });
    expect(n.sources.get('H')!.filter((p) => readCheckbox(p.properties['Archived?']))).toHaveLength(1);
  });

  it('asks for the databases to be chosen when they are not set', async () => {
    const n = new FakeNotion('B', 'H');
    const w = createNotionWriter(n.client, () => ({ booksDataSourceId: '', highlightsDataSourceId: '' }));
    await expect(w.write(snap(['h1']), signal())).rejects.toBeInstanceOf(ImportFailure);
    expect(n.log).toEqual([]);
  });

  it('writes nothing when already aborted', async () => {
    const n = new FakeNotion('B', 'H');
    const ac = new AbortController();
    ac.abort();
    await expect(createNotionWriter(n.client, () => T).write(snap(['h1']), ac.signal)).rejects.toThrow();
    expect(n.log).toEqual([]);
  });
});
