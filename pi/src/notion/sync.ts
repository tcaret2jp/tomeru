import type { KindleBook, KindleHighlight } from '../kindle/types.js';
import type { NotionClient } from './client.js';
import { queryAll } from './query.js';
import {
  type Page,
  readCheckbox,
  readExternalFileUrl,
  readNumber,
  readRelationIds,
  readSelect,
  readText,
  richText,
  storedText,
} from './props.js';

export interface SyncTargets {
  booksDataSourceId: string;
  highlightsDataSourceId: string;
}

export interface SyncResult {
  booksAdded: number;
  booksUpdated: number;
  highlightsAdded: number;
  highlightsUpdated: number;
  unchanged: number;
  /** Highlights not written, with the reason (unknown book, too large). */
  skipped: string[];
  /** Notion pages that share an ID with another page; only the first is used. */
  duplicates: string[];
}

const MAX_TEXT = 2000 * 100; // 100 rich text objects of 2000 characters
const MAX_BODY_BYTES = 400_000; // Notion rejects request bodies over 500 KB

export class SyncInputError extends Error {
  override name = 'SyncInputError';
}

const tooLong = (s: string | undefined) => s !== undefined && Array.from(s).length > MAX_TEXT;

/** IDs must be non-empty and fit in one rich text object, or they would not match on the next run. */
function checkKey(kind: string, value: string): void {
  if (value === '' || value !== value.trim() || Array.from(value).length > 2000) {
    throw new SyncInputError(`${kind} must be a non-empty string without surrounding spaces, at most 2000 characters`);
  }
}

/** One sync or archive at a time per pair of data sources, so two runs cannot interleave. */
export function targetKey(t: SyncTargets): string {
  return `${t.booksDataSourceId}|${t.highlightsDataSourceId}`;
}

const running = new Map<string, Promise<unknown>>();
export function exclusive<T>(key: string, job: () => Promise<T>): Promise<T> {
  const run = (running.get(key) ?? Promise.resolve()).then(job);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  running.set(key, tail);
  void tail.then(() => running.get(key) === tail && running.delete(key));
  return run;
}

const nonEmpty = (property: string) => ({ property, rich_text: { is_not_empty: true } });

function bookProps(b: KindleBook, only?: { title: boolean; author: boolean; cover: boolean }): Record<string, unknown> {
  const all = !only;
  const props: Record<string, unknown> = {};
  if (all || only.title) props.Title = { title: richText(b.title) };
  if (all || only.author) props.Author = { rich_text: richText(b.author ?? '') };
  if (all) props.ASIN = { rich_text: richText(b.asin) };
  if (all || only.cover) {
    props.Cover = { files: b.coverUrl ? [{ type: 'external', name: 'cover', external: { url: b.coverUrl } }] : [] };
  }
  return props;
}

function highlightProps(h: KindleHighlight, bookPageId: string, only?: Set<string>): Record<string, unknown> {
  const all: Record<string, unknown> = {
    Text: { title: richText(h.text) },
    Note: { rich_text: richText(h.note ?? '') },
    Location: { number: h.location ?? null },
    Page: { number: h.page ?? null },
    Color: { select: h.color ? { name: h.color } : null },
    'Highlight ID': { rich_text: richText(h.id) },
    'Archived?': { checkbox: false },
    Book: { relation: [{ id: bookPageId }] },
  };
  if (!only) return all;
  return Object.fromEntries(Object.entries(all).filter(([k]) => only.has(k)));
}

function bookDiff(page: Page, b: KindleBook) {
  return {
    title: readText(page.properties.Title) !== storedText(b.title),
    author: readText(page.properties.Author) !== storedText(b.author ?? ''),
    cover: (readExternalFileUrl(page.properties.Cover) ?? '') !== (b.coverUrl ?? ''),
  };
}

/**
 * The properties of an existing highlight that differ from Kindle. The Book link is only
 * filled in when empty: a link to a book without an ASIN was made by hand and stays.
 */
function highlightDiff(page: Page, h: KindleHighlight, bookPageId: string): Set<string> {
  const p = page.properties;
  const d = new Set<string>();
  if (readText(p.Text) !== storedText(h.text)) d.add('Text');
  if (readText(p.Note) !== storedText(h.note ?? '')) d.add('Note');
  if (readNumber(p.Location) !== h.location) d.add('Location');
  if (readNumber(p.Page) !== h.page) d.add('Page');
  if (readSelect(p.Color) !== h.color) d.add('Color');
  if (readCheckbox(p['Archived?'])) d.add('Archived?');
  if (readRelationIds(p.Book).length === 0) d.add('Book');
  return d;
}

/** Index pages by a text property, keeping the first page and listing the rest as duplicates. */
function indexBy(pages: Page[], property: string, duplicates: string[]): Map<string, Page> {
  const map = new Map<string, Page>();
  for (const page of pages) {
    const key = readText(page.properties[property]);
    if (key === '') continue; // hand-entered rows (no ASIN / Highlight ID) are never touched
    if (map.has(key)) duplicates.push(`${property} ${key}`);
    else map.set(key, page);
  }
  return map;
}

/**
 * Write books and highlights to Notion. Existing rows are matched by ASIN and
 * Highlight ID, and only rows that changed are written, so running it again
 * with the same input changes nothing. Rows without an ASIN or Highlight ID
 * (entered by hand) are never read as ours and never changed.
 */
export async function syncToNotion(
  client: NotionClient,
  targets: SyncTargets,
  books: KindleBook[],
  highlights: KindleHighlight[],
  signal?: AbortSignal,
): Promise<SyncResult> {
  // Check everything before anything is written.
  const uniqueBooks = new Map<string, KindleBook>();
  for (const b of books) {
    checkKey('ASIN', b.asin);
    if (!uniqueBooks.has(b.asin)) uniqueBooks.set(b.asin, b); // first one wins
  }
  const uniqueHighlights = new Map<string, KindleHighlight>();
  for (const h of highlights) {
    checkKey('Highlight ID', h.id);
    checkKey('ASIN', h.asin);
    if (!uniqueHighlights.has(h.id)) uniqueHighlights.set(h.id, h);
  }
  return exclusive(targetKey(targets), () => run(client, targets, [...uniqueBooks.values()], [...uniqueHighlights.values()], signal));
}

async function run(
  client: NotionClient,
  targets: SyncTargets,
  books: KindleBook[],
  highlights: KindleHighlight[],
  signal: AbortSignal | undefined,
): Promise<SyncResult> {
  const result: SyncResult = {
    booksAdded: 0,
    booksUpdated: 0,
    highlightsAdded: 0,
    highlightsUpdated: 0,
    unchanged: 0,
    skipped: [],
    duplicates: [],
  };

  const existingBooks = indexBy(await queryAll(client, targets.booksDataSourceId, nonEmpty('ASIN'), signal), 'ASIN', result.duplicates);
  const bookPageIds = new Map<string, string>();
  const parent = (id: string) => ({ type: 'data_source_id', data_source_id: id });

  for (const book of books) {
    signal?.throwIfAborted();
    if (tooLong(book.title) || tooLong(book.author)) {
      result.skipped.push(`book ${book.asin}: too long`);
      continue;
    }
    const page = existingBooks.get(book.asin);
    if (!page) {
      const created = await client.request<Page>('POST', '/v1/pages', {
        parent: parent(targets.booksDataSourceId),
        properties: bookProps(book),
      }, { signal });
      bookPageIds.set(book.asin, created.id);
      result.booksAdded++;
      continue;
    }
    bookPageIds.set(book.asin, page.id);
    const d = bookDiff(page, book);
    if (d.title || d.author || d.cover) {
      await client.request('PATCH', `/v1/pages/${page.id}`, { properties: bookProps(book, d) }, { idempotent: true, signal });
      result.booksUpdated++;
    } else result.unchanged++;
  }
  // Books we did not just write may still own highlights already in Notion.
  for (const [asin, page] of existingBooks) if (!bookPageIds.has(asin)) bookPageIds.set(asin, page.id);

  const existingHighlights = indexBy(
    await queryAll(client, targets.highlightsDataSourceId, nonEmpty('Highlight ID'), signal),
    'Highlight ID',
    result.duplicates,
  );

  for (const h of highlights) {
    signal?.throwIfAborted();
    const bookPageId = bookPageIds.get(h.asin);
    if (!bookPageId) {
      result.skipped.push(`highlight ${h.id}: unknown book ${h.asin}`);
      continue;
    }
    if (tooLong(h.text) || tooLong(h.note)) {
      result.skipped.push(`highlight ${h.id}: too long`);
      continue;
    }
    const page = existingHighlights.get(h.id);
    if (!page) {
      const body = { parent: parent(targets.highlightsDataSourceId), properties: highlightProps(h, bookPageId) };
      if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) {
        result.skipped.push(`highlight ${h.id}: too large`);
        continue;
      }
      await client.request('POST', '/v1/pages', body, { signal });
      result.highlightsAdded++;
      continue;
    }
    const d = highlightDiff(page, h, bookPageId);
    if (d.size === 0) {
      result.unchanged++;
      continue;
    }
    const body = { properties: highlightProps(h, bookPageId, d) };
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) {
      result.skipped.push(`highlight ${h.id}: too large`);
      continue;
    }
    await client.request('PATCH', `/v1/pages/${page.id}`, body, { idempotent: true, signal });
    result.highlightsUpdated++;
  }
  return result;
}
