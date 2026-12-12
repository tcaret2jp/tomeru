import { describe, expect, it } from 'vitest';
import { FakeNotion } from '../notion/fake.js';
import { createApp } from './app.js';

const ME = { 'Tailscale-User-Login': 'me@github', 'Content-Type': 'application/json' };
const T = { booksDataSourceId: 'B', highlightsDataSourceId: 'H' };

function setup(targets = T) {
  const n = new FakeNotion('B', 'H');
  // The fake needs a few things real Notion has: page lookup, a parent, and title search.
  const real = n.client.request.bind(n.client) as (...a: unknown[]) => Promise<any>;
  const client = {
    request: async (m: string, p: string, b?: any, o?: unknown) => {
      const page = p.match(/^\/v1\/pages\/([^/]+)$/);
      if (m === 'GET' && page) {
        for (const [src, pages] of n.sources) {
          const found = pages.find((x) => x.id === page[1]);
          if (found) return { ...found, parent: { type: 'data_source_id', data_source_id: src } };
        }
        const { NotionError } = await import('../notion/client.js');
        throw new NotionError('not found', 404, 'object_not_found');
      }
      if (p.endsWith('/query') && b?.filter?.title) {
        const q = b.filter.title.contains.toLowerCase();
        const src = p.split('/')[3]!;
        const results = n.sources.get(src)!.filter((x) => (x.properties.Title?.title ?? []).map((t) => t.plain_text).join('').toLowerCase().includes(q));
        return { results, has_more: false, next_cursor: null };
      }
      if (p.endsWith('/query') && b?.sorts) {
        return { results: [...n.sources.get(p.split('/')[3]!)!].reverse().slice(0, 20), has_more: false, next_cursor: null };
      }
      return real(m, p, b, o);
    },
  } as never;
  const app = createApp({ allowedLogins: ['me@github'], allowedOrigins: [], books: { client, targets: () => targets } });
  return { app, n };
}

const post = (app: ReturnType<typeof setup>['app'], path: string, body: unknown) =>
  app.request(path, { method: 'POST', headers: ME, body: JSON.stringify(body) });

describe('books', () => {
  it('adds a paper book without an ASIN and finds it by title', async () => {
    const { app, n } = setup();
    const res = await post(app, '/v1/books', { title: '  Deep Work ', author: 'Cal Newport', isbn: '978-4-7993-1900-0' });
    expect(res.status).toBe(201);
    const [book] = (await res.json()).books;
    expect(book).toMatchObject({ title: 'Deep Work', author: 'Cal Newport', source: '紙' });
    expect(n.sources.get('B')![0]!.properties.ASIN).toBeUndefined();
    const found = await (await app.request('/v1/books?q=deep', { headers: ME })).json();
    expect(found.books.map((b: { title: string }) => b.title)).toEqual(['Deep Work']);
  });

  it('lists recent books when there is no search text', async () => {
    const { app } = setup();
    await post(app, '/v1/books', { title: 'A' });
    await post(app, '/v1/books', { title: 'B' });
    const res = await (await app.request('/v1/books', { headers: ME })).json();
    expect(res.books.map((b: { title: string }) => b.title)).toEqual(['B', 'A']);
  });

  it.each([
    [{}],
    [{ title: '   ' }],
    [{ title: 5 }],
    [{ title: 'x'.repeat(501) }],
    [{ title: 'x', isbn: 'abc' }],
    [{ title: 'x', isbn: '----------' }],
    [{ title: 'x', isbn: 'XXXXXXXXXX' }],
    [{ title: 'x', isbn: '123456789012' }],
    [[]],
  ])('rejects a bad book %j', async (body) => {
    const { app, n } = setup();
    expect((await post(app, '/v1/books', body)).status).toBe(400);
    expect(n.sources.get('B')).toHaveLength(0);
  });

  it('asks for the databases to be chosen first', async () => {
    const { app } = setup({ booksDataSourceId: '', highlightsDataSourceId: '' });
    const res = await app.request('/v1/books', { headers: ME });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toMatch(/not set/);
  });
});

describe('manual highlights', () => {
  async function withBook() {
    const s = setup();
    const book = (await (await post(s.app, '/v1/books', { title: 'Deep Work' })).json()).books[0];
    return { ...s, bookId: book.id as string };
  }

  it('adds a highlight linked to the book, leaving Kindle-only fields empty', async () => {
    const { app, n, bookId } = await withBook();
    const res = await post(app, '/v1/highlights', { bookId, text: ' A quote ', page: 42, note: 'why', tags: ['work', 'work', 'focus'] });
    expect(res.status).toBe(201);
    const row = n.sources.get('H')![0]!;
    expect(row.properties.Text!.title![0]!.plain_text).toBe('A quote');
    expect(row.properties.Book!.relation).toEqual([{ id: bookId }]);
    expect(row.properties.Page!.number).toBe(42);
    expect(row.properties['Highlight ID']).toBeUndefined();
    expect(row.properties.Location).toBeUndefined();
    expect(row.properties.Color).toBeUndefined();
  });

  it('does not add twice when the same clientId is sent again', async () => {
    const { app, n, bookId } = await withBook();
    const first = await (await post(app, '/v1/highlights', { bookId, text: 'q', clientId: 'abcdefgh1' })).json();
    const again = await (await post(app, '/v1/highlights', { bookId, text: 'q', clientId: 'abcdefgh1' })).json();
    expect(first.duplicate).toBe(false);
    expect(again).toEqual({ id: first.id, duplicate: true });
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it('adds once when the same clientId arrives twice at the same moment', async () => {
    const { app, n, bookId } = await withBook();
    const body = { bookId, text: 'q', clientId: 'abcdefgh2' };
    const [a, b] = await Promise.all([post(app, '/v1/highlights', body), post(app, '/v1/highlights', body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it('can retry a clientId whose first try failed', async () => {
    const { app, n, bookId } = await withBook();
    n.failNext = { match: /POST \/v1\/pages/, error: new Error('lost') };
    const body = { bookId, text: 'q', clientId: 'abcdefgh3' };
    expect((await post(app, '/v1/highlights', body)).status).toBe(500);
    expect((await post(app, '/v1/highlights', body)).status).toBe(201);
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it('does not mistake a retry for a duplicate when the databases changed', async () => {
    const n = new FakeNotion('B', 'H', 'B2', 'H2');
    const client = n.client;
    let targets = T;
    const app = createApp({ allowedLogins: ['me@github'], allowedOrigins: [], books: { client, targets: () => targets } });
    const b1 = (await (await post(app, '/v1/books', { title: 'One' })).json()).books[0].id;
    expect((await post(app, '/v1/highlights', { bookId: b1, text: 'q', clientId: 'abcdefgh4' })).status).toBe(201);
    targets = { booksDataSourceId: 'B2', highlightsDataSourceId: 'H2' };
    const b2 = (await (await post(app, '/v1/books', { title: 'Two' })).json()).books[0].id;
    const res = await post(app, '/v1/highlights', { bookId: b2, text: 'q', clientId: 'abcdefgh4' });
    expect(res.status).toBe(201);
    expect((await res.json()).duplicate).toBe(false);
    expect(n.sources.get('H2')).toHaveLength(1);
  });

  it('refuses a book that is not in DB_Books', async () => {
    const { app, n } = await withBook();
    const other = n.addRow('H', { Text: { title: [{ text: { content: 'row in the highlights DB' } }] } });
    expect((await post(app, '/v1/highlights', { bookId: other.id, text: 'q' })).status).toBe(400);
    expect((await post(app, '/v1/highlights', { bookId: '00000000-0000-0000-0000-000000000000', text: 'q' })).status).toBe(400);
    expect(n.sources.get('H')).toHaveLength(1);
  });

  it.each([
    [{ text: '' }],
    [{ text: 5 }],
    [{ text: 'x', page: 0 }],
    [{ text: 'x', page: 1.5 }],
    [{ text: 'x', page: '3' }],
    [{ text: 'x', tags: 'a' }],
    [{ text: 'x', tags: ['a,b'] }],
    [{ text: 'x', tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }],
    [{ text: 'x', clientId: 'short' }],
    [{ text: 'x', bookId: 'nope' }],
  ])('rejects %j', async (extra) => {
    const { app, n, bookId } = await withBook();
    const res = await post(app, '/v1/highlights', { bookId, ...extra });
    expect(res.status).toBe(400);
    expect(n.sources.get('H')).toHaveLength(0);
  });

  it('undoes a highlight added by hand by archiving it, and nothing else', async () => {
    const { app, n, bookId } = await withBook();
    const id = (await (await post(app, '/v1/highlights', { bookId, text: 'q' })).json()).id as string;
    n.sources.get('H')!.find((x) => x.id === id)!.properties['Highlight ID'] = { rich_text: [] };
    const noCol = n.addRow('H', { Text: { title: [{ text: { content: 'no id column' } }] } });
    expect((await post(app, `/v1/highlights/${noCol.id}/archive`, {})).status).toBe(400);
    const kindle = n.addRow('H', { Text: { title: [{ text: { content: 'from kindle' } }] }, 'Highlight ID': { rich_text: [{ text: { content: 'abc' } }] } });
    expect((await post(app, `/v1/highlights/${kindle.id}/archive`, {})).status).toBe(400);
    expect(n.sources.get('H')!.find((x) => x.id === kindle.id)!.properties['Archived?']).toBeUndefined();
    expect((await post(app, `/v1/highlights/${bookId}/archive`, {})).status).toBe(400);
    expect((await post(app, '/v1/highlights/not-an-id/archive', {})).status).toBe(400);
    const res = await post(app, `/v1/highlights/${id}/archive`, {});
    expect(res.status).toBe(200);
    expect(n.sources.get('H')!.find((x) => x.id === id)!.properties['Archived?']!.checkbox).toBe(true);
    // Again: still fine.
    expect((await post(app, `/v1/highlights/${id}/archive`, {})).status).toBe(200);
  });

  it('is owner-only and needs JSON', async () => {
    const { app, bookId } = await withBook();
    expect((await app.request('/v1/highlights', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect((await app.request('/v1/highlights', { method: 'POST', headers: { 'Tailscale-User-Login': 'me@github' }, body: JSON.stringify({ bookId, text: 'q' }) })).status).toBe(400);
  });
});
