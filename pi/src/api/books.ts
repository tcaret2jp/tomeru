import { Hono } from 'hono';
import type { ApiError, BookSummary, BooksResponse, NewBookRequest, NewHighlightRequest, NewHighlightResponse } from '@marginalia/shared';
import { NotionError, type NotionClient } from '../notion/client.js';
import { type Page, readText, richText } from '../notion/props.js';
import type { SyncTargets } from '../notion/sync.js';
import type { ApiEnv } from './guard.js';

export interface BookRouteDeps {
  client: NotionClient;
  targets: () => SyncTargets;
  now?: () => number;
}

const MAX_TEXT = 2000 * 100;
const MAX_TITLE = 500;
const MAX_TAGS = 10;
const MAX_TAG = 100;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** How long a clientId is remembered, so a retry after a lost reply does not add twice. */
const REMEMBER_MS = 60 * 60_000;
const MAX_REMEMBERED = 1000;
const MAX_IN_FLIGHT = 50;

class Invalid extends Error {}

const len = (s: string) => Array.from(s).length;
const str = (v: unknown, name: string, max: number, required = false): string | undefined => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new Invalid(`"${name}" is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw new Invalid(`"${name}" must be text`);
  const s = v.trim();
  if (s === '' && required) throw new Invalid(`"${name}" is required`);
  if (len(s) > max) throw new Invalid(`"${name}" is too long`);
  return s === '' ? undefined : s;
};

function noDashes(id: string | undefined): string {
  return (id ?? '').replace(/-/g, '').toLowerCase();
}

function toBook(page: Page): BookSummary {
  const asin = readText(page.properties.ASIN);
  const isbn = readText(page.properties.ISBN);
  return {
    id: page.id,
    title: readText(page.properties.Title),
    author: readText(page.properties.Author),
    isbn,
    source: asin && isbn ? 'Kindle・紙' : asin ? 'Kindle' : isbn ? '紙' : '',
  };
}

interface QueryResponse {
  results: Page[];
}

/** Find a book, add a book, and add a highlight by hand (paper books and quick notes). */
export function bookRoutes(deps: BookRouteDeps): Hono<ApiEnv> {
  const r = new Hono<ApiEnv>();
  const now = deps.now ?? Date.now;
  const remembered = new Map<string, { id: string; at: number }>();
  const inFlight = new Map<string, Promise<string>>();

  const bad = (c: { json: (b: ApiError, s: 400) => Response }, detail: string) => c.json({ error: 'bad_request', detail }, 400);
  const targets = () => {
    const t = deps.targets();
    if (!t.booksDataSourceId || !t.highlightsDataSourceId) throw new Invalid('The Notion databases are not set yet. Choose them in the settings.');
    return t;
  };

  function remember(clientId: string, id: string) {
    const cutoff = now() - REMEMBER_MS;
    for (const [k, v] of remembered) if (v.at < cutoff) remembered.delete(k);
    while (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
    remembered.set(clientId, { id, at: now() });
  }

  r.get('/v1/books', async (c) => {
    try {
      const q = (c.req.query('q') ?? '').trim();
      if (len(q) > MAX_TITLE) throw new Invalid('"q" is too long');
      const t = targets();
      const body: Record<string, unknown> = { page_size: 20 };
      if (q) {
        body.filter = { property: 'Title', title: { contains: q } };
      } else {
        // No search text: the books touched most recently, for the picker.
        body.sorts = [{ timestamp: 'last_edited_time', direction: 'descending' }];
      }
      const res = await deps.client.request<QueryResponse>('POST', `/v1/data_sources/${t.booksDataSourceId}/query`, body, { idempotent: true });
      return c.json({ books: res.results.map(toBook) } satisfies BooksResponse);
    } catch (err) {
      if (err instanceof Invalid) return bad(c, err.message);
      throw err;
    }
  });

  r.post('/v1/books', async (c) => {
    let input: NewBookRequest;
    try {
      const raw = (await c.req.json().catch(() => {
        throw new Invalid('The body is not valid JSON');
      })) as Record<string, unknown>;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Invalid('The body must be an object');
      input = {
        title: str(raw.title, 'title', MAX_TITLE, true)!,
        author: str(raw.author, 'author', MAX_TITLE),
        isbn: str(raw.isbn, 'isbn', 40),
      };
      if (input.isbn) {
        const digits = input.isbn.replace(/-/g, '');
        if (!/^(\d{9}[\dXx]|\d{13})$/.test(digits)) throw new Invalid('"isbn" must be an ISBN-10 or ISBN-13');
      }
      const t = targets();
      // Paper-style row: Title, Author, ISBN only. ASIN stays empty, so imports never touch it.
      const page = await deps.client.request<Page>('POST', '/v1/pages', {
        parent: { type: 'data_source_id', data_source_id: t.booksDataSourceId },
        properties: {
          Title: { title: richText(input.title) },
          ...(input.author ? { Author: { rich_text: richText(input.author) } } : {}),
          ...(input.isbn ? { ISBN: { rich_text: richText(input.isbn) } } : {}),
        },
      });
      return c.json({ books: [toBook(page)] } satisfies BooksResponse, 201);
    } catch (err) {
      if (err instanceof Invalid) return bad(c, err.message);
      throw err;
    }
  });

  r.post('/v1/highlights', async (c) => {
    try {
      const raw = (await c.req.json().catch(() => {
        throw new Invalid('The body is not valid JSON');
      })) as Record<string, unknown>;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Invalid('The body must be an object');
      const text = str(raw.text, 'text', MAX_TEXT, true)!;
      const note = str(raw.note, 'note', MAX_TEXT);
      const bookId = str(raw.bookId, 'bookId', 64, true)!;
      if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(bookId)) throw new Invalid('"bookId" is not a Notion page ID');
      let page: number | undefined;
      if (raw.page !== undefined && raw.page !== null) {
        if (typeof raw.page !== 'number' || !Number.isInteger(raw.page) || raw.page < 1 || raw.page > 100_000) throw new Invalid('"page" must be a whole number from 1 to 100000');
        page = raw.page;
      }
      let tags: string[] = [];
      if (raw.tags !== undefined && raw.tags !== null) {
        if (!Array.isArray(raw.tags) || raw.tags.length > MAX_TAGS) throw new Invalid(`"tags" must be a list of at most ${MAX_TAGS}`);
        tags = [...new Set(raw.tags.map((t) => str(t, 'tag', MAX_TAG, true)!))];
        if (tags.some((t) => t.includes(','))) throw new Invalid('A tag must not contain a comma');
      }
      let clientId: string | undefined;
      if (raw.clientId !== undefined && raw.clientId !== null) {
        if (typeof raw.clientId !== 'string' || !CLIENT_ID.test(raw.clientId)) throw new Invalid('"clientId" must be 8 to 64 letters, digits, - or _');
        clientId = raw.clientId;
      }
      const t = targets();

      // A retry only counts when it targets the same databases and book.
      const key = clientId ? `${noDashes(t.booksDataSourceId)}|${noDashes(t.highlightsDataSourceId)}|${noDashes(bookId)}|${clientId}` : undefined;
      if (key) {
        const seen = remembered.get(key);
        if (seen && seen.at >= now() - REMEMBER_MS) return c.json({ id: seen.id, duplicate: true } satisfies NewHighlightResponse);
        const pending = inFlight.get(key);
        if (pending) return c.json({ id: await pending, duplicate: true } satisfies NewHighlightResponse);
        if (inFlight.size >= MAX_IN_FLIGHT) return c.json({ error: 'busy', detail: 'Too many saves at once. Try again in a moment.' } satisfies ApiError, 429);
      }

      const create = async (): Promise<string> => {
        // The book must be a row of DB_Books: never link to a page from somewhere else.
        const book = await deps.client
          .request<Page>('GET', `/v1/pages/${bookId}`)
          .catch((err: unknown) => {
            if (err instanceof NotionError && (err.status === 404 || err.status === 400)) throw new Invalid('That book was not found');
            throw err;
          });
        if (noDashes(book.parent?.data_source_id) !== noDashes(t.booksDataSourceId)) throw new Invalid('That book was not found');
        const created = await deps.client.request<Page>('POST', '/v1/pages', {
          parent: { type: 'data_source_id', data_source_id: t.highlightsDataSourceId },
          properties: {
            Text: { title: richText(text) },
            Book: { relation: [{ id: book.id }] },
            ...(page !== undefined ? { Page: { number: page } } : {}),
            ...(note ? { Note: { rich_text: richText(note) } } : {}),
            ...(tags.length > 0 ? { Tags: { multi_select: tags.map((name) => ({ name })) } } : {}),
          },
        });
        if (key) remember(key, created.id);
        return created.id;
      };

      const job = create();
      if (key) {
        inFlight.set(key, job);
        void job.then(
          () => inFlight.delete(key),
          () => inFlight.delete(key),
        );
      }
      return c.json({ id: await job, duplicate: false } satisfies NewHighlightResponse, 201);
    } catch (err) {
      if (err instanceof Invalid) return bad(c, err.message);
      throw err;
    }
  });

  // Undo for a highlight added by hand: set Archived? (nothing is deleted). Only rows without a
  // Highlight ID, in DB_Highlights, so a highlight imported from Kindle cannot be hidden this way.
  r.post('/v1/highlights/:id/archive', async (c) => {
    try {
      const id = c.req.param('id');
      if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(id)) throw new Invalid('"id" is not a Notion page ID');
      const t = targets();
      const page = await deps.client.request<Page>('GET', `/v1/pages/${id}`).catch((err: unknown) => {
        if (err instanceof NotionError && (err.status === 404 || err.status === 400)) throw new Invalid('That highlight was not found');
        throw err;
      });
      if (noDashes(page.parent?.data_source_id) !== noDashes(t.highlightsDataSourceId)) throw new Invalid('That highlight was not found');
      const hid = page.properties['Highlight ID'];
      // The column must exist: a renamed column must not make Kindle rows look hand-entered.
      if (!hid || !Array.isArray(hid.rich_text) || readText(hid) !== '') throw new Invalid('Only highlights added by hand can be undone here');
      await deps.client.request('PATCH', `/v1/pages/${page.id}`, { properties: { 'Archived?': { checkbox: true } } }, { idempotent: true });
      return c.json({ archived: true });
    } catch (err) {
      if (err instanceof Invalid) return bad(c, err.message);
      throw err;
    }
  });

  return r;
}
