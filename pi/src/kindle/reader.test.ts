import { describe, expect, it } from 'vitest';
import { ImportFailure } from '../importer.js';
import { collectLibrary, fetchAnnotationsPage, type RawAnnotationsPage, type RawBook, type RawLibrary } from './notebook-page.js';
import { createNotebookReader, parseHeader, toHighlight } from './reader.js';
import { AmazonSession, type BrowserSession } from './session.js';

const NOTEBOOK = 'https://read.amazon.co.jp/notebook';
const page = (over: Partial<RawAnnotationsPage> = {}): RawAnnotationsPage => ({ highlights: [], withoutId: 0, valid: true, nextToken: '', limitState: '', truncated: false, ...over });
const hl = (id: string, text = 't') => ({ id, header: 'Yellow highlight | Location: 10', text, note: '' });

function setup(opts: { signedOutUntilLogin?: boolean; landing?: string; books?: RawBook[]; complete?: boolean; pages?: Record<string, RawAnnotationsPage[]> } = {}) {
  const calls: Array<{ asin: string; token: string; limitState: string }> = [];
  const served: Record<string, number> = {};
  const state = { closed: 0, loggedIn: false };
  const browser: BrowserSession = {
    goto: async () => ({ url: opts.signedOutUntilLogin && !state.loggedIn ? 'https://www.amazon.co.jp/ap/signin' : opts.landing ?? NOTEBOOK, status: 200 }),
    waitForUrl: async () => true,
    fill: async () => ((state.loggedIn = true), true),
    click: async () => true,
    submit: async () => true,
    evaluate: (async (fn: unknown, arg: { asin: string; token: string; limitState: string }) => {
      if (fn === collectLibrary) return { books: opts.books ?? [{ asin: 'B1', title: 'Book One', author: 'By: Someone', coverUrl: 'https://img/1.jpg' }], complete: opts.complete ?? true } satisfies RawLibrary;
      if (fn === fetchAnnotationsPage) {
        calls.push({ ...arg });
        const list = opts.pages?.[arg.asin] ?? [page()];
        const i = (served[arg.asin] = (served[arg.asin] ?? -1) + 1);
        return list[Math.min(i, list.length - 1)];
      }
      throw new Error('unexpected evaluate');
    }) as BrowserSession['evaluate'],
    close: async () => void state.closed++,
  };
  const session = new AmazonSession(async () => browser, undefined, Date.now, opts.signedOutUntilLogin ? async () => ({ username: 'u', password: 'p' }) : undefined);
  return { reader: createNotebookReader({ session, pauseMs: 0 }), session, calls, state };
}

const signal = () => new AbortController().signal;

describe('parseHeader', () => {
  it('reads colour, location and page in English and Japanese', () => {
    expect(parseHeader('Yellow highlight | Location: 1,234')).toEqual({ color: 'yellow', location: 1234 });
    expect(parseHeader('ピンクのハイライト | 位置: 55')).toEqual({ color: 'pink', location: 55 });
    expect(parseHeader('Blue highlight | Page: 12')).toEqual({ color: 'blue', page: 12 });
    expect(parseHeader('Orange highlight')).toEqual({ color: 'orange' });
    expect(parseHeader('')).toEqual({});
  });
  it('adds a note only when there is one', () => {
    expect(toHighlight('B1', { ...hl('h1'), note: 'mine' }).note).toBe('mine');
    expect('note' in toHighlight('B1', hl('h1'))).toBe(false);
  });
});

describe('createNotebookReader', () => {
  it('reads books, follows the paging token and marks a clean book as fully read', async () => {
    const t = setup({ pages: { B1: [page({ highlights: [hl('a'), hl('b')], nextToken: 'T2', limitState: 'L2' }), page({ highlights: [hl('b'), hl('c')] })] } });
    const snap = await t.reader.read(signal());
    expect(snap.books).toEqual([{ asin: 'B1', title: 'Book One', author: 'Someone', coverUrl: 'https://img/1.jpg' }]);
    expect(snap.highlights.map((h) => h.id)).toEqual(['a', 'b', 'c']);
    expect(snap.fullyRead.get('B1')).toEqual(new Set(['a', 'b', 'c']));
    expect(t.calls).toEqual([{ asin: 'B1', token: '', limitState: '' }, { asin: 'B1', token: 'T2', limitState: 'L2' }]);
    expect(t.session.state()).toBe('signed_in');
    expect(t.state.closed).toBe(1);
  });

  it('never marks a book fully read when it is empty or cut for export limits', async () => {
    const books: RawBook[] = [
      { asin: 'E', title: 'Empty', author: '', coverUrl: 'data:x' },
      { asin: 'T', title: 'Cut', author: '', coverUrl: '' },
    ];
    const t = setup({ books, pages: { E: [page()], T: [page({ highlights: [hl('x')], truncated: true })] } });
    const snap = await t.reader.read(signal());
    expect(snap.fullyRead.size).toBe(0);
    expect(snap.highlights).toHaveLength(1);
    expect(snap.books[0]).toEqual({ asin: 'E', title: 'Empty' });
  });

  it('stops with a clear message when signed out, and records it', async () => {
    const t = setup({ landing: 'https://www.amazon.co.jp/ap/signin' });
    await expect(t.reader.read(signal())).rejects.toThrow(/Signed out of Amazon/);
    expect(t.session.state()).toBe('needs_login');
    expect(t.state.closed).toBe(1);
  });

  it('signs in again from 1Password before calling the session lost', async () => {
    const t = setup({ signedOutUntilLogin: true });
    const snap = await t.reader.read(signal());
    expect(snap.books).toHaveLength(1);
    expect(t.session.state()).toBe('signed_in');
  });

  it('refuses a page whose highlights have no ID, so nothing is written wrongly', async () => {
    const t = setup({ pages: { B1: [page({ highlights: [hl('a')], withoutId: 1 })] } });
    const err = await t.reader.read(signal()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImportFailure);
    expect(t.state.closed).toBe(1);
  });

  it('refuses a response that is not a page of highlights, so a partial book is never "complete"', async () => {
    const t = setup({ pages: { B1: [page({ highlights: [hl('a')], nextToken: 'T2' }), page({ valid: false })] } });
    await expect(t.reader.read(signal())).rejects.toThrow(/not a page of highlights/);
  });

  it('refuses a library that could not be loaded to its end', async () => {
    const t = setup({ complete: false });
    await expect(t.reader.read(signal())).rejects.toThrow(/whole Kindle library/);
    expect(t.calls).toHaveLength(0);
  });

  it('closes the browser when cancelled in the middle of a page request', async () => {
    const c = new AbortController();
    const t = setup();
    const p = t.reader.read(c.signal);
    c.abort();
    await expect(p).rejects.toBeDefined();
    expect(t.state.closed).toBeGreaterThanOrEqual(1);
  });

  it('stops between books when cancelled', async () => {
    const c = new AbortController();
    const books: RawBook[] = [{ asin: 'A', title: 'A', author: '', coverUrl: '' }, { asin: 'B', title: 'B', author: '', coverUrl: '' }];
    const t = setup({ books });
    c.abort();
    await expect(t.reader.read(c.signal)).rejects.toThrow(/stopped/);
    expect(t.calls).toHaveLength(0);
  });
});
