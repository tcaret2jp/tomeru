import type { NotionClient } from './client.js';
import { queryAll } from './query.js';
import { type Page, readCheckbox, readRelationIds, readText } from './props.js';
import { type SyncTargets, exclusive, targetKey } from './sync.js';

export interface ArchiveResult {
  archived: number;
  /** Books left alone because archiving would remove most of their highlights. */
  suspicious: string[];
}

export interface ArchiveOptions {
  /** Allow archiving a large share of one book's highlights. Off by default. */
  force?: boolean;
}

const nonEmpty = (property: string) => ({ property, rich_text: { is_not_empty: true } });

/**
 * Losing more than this share of the active highlights at once looks like a
 * reading failure, not a deletion. It applies to a book with more than SMALL
 * active highlights, and to the whole batch.
 */
const MAX_SHARE = 0.5;
const SMALL = 3;

/**
 * Mark highlights that are gone from Kindle by setting Archived? to true.
 *
 * `fullyRead` has one entry per book that was read all the way to the end,
 * with the Highlight IDs seen. Books not in it are not touched, so a book
 * that failed half way never loses highlights. Rows are never deleted, and
 * rows without a Highlight ID (entered by hand) are never changed.
 */
export function archiveMissing(
  client: NotionClient,
  targets: SyncTargets,
  fullyRead: Map<string, Set<string>>,
  options: ArchiveOptions = {},
  signal?: AbortSignal,
): Promise<ArchiveResult> {
  return exclusive(targetKey(targets), () => run(client, targets, fullyRead, options, signal));
}

async function run(
  client: NotionClient,
  targets: SyncTargets,
  fullyRead: Map<string, Set<string>>,
  options: ArchiveOptions,
  signal: AbortSignal | undefined,
): Promise<ArchiveResult> {
  const result: ArchiveResult = { archived: 0, suspicious: [] };
  if (fullyRead.size === 0) return result;

  const books = await queryAll(client, targets.booksDataSourceId, nonEmpty('ASIN'), signal);
  const asinByPageId = new Map<string, string>();
  for (const b of books) asinByPageId.set(b.id, readText(b.properties.ASIN));

  const highlights = await queryAll(client, targets.highlightsDataSourceId, nonEmpty('Highlight ID'), signal);
  // A highlight seen under any book is not gone, even if Notion links it to another one.
  const seenAnywhere = new Set<string>();
  for (const ids of fullyRead.values()) for (const id of ids) seenAnywhere.add(id);
  const gone = new Map<string, Page[]>(); // asin -> highlights missing from Kindle
  const active = new Map<string, number>(); // asin -> highlights not yet archived
  for (const page of highlights) {
    if (readCheckbox(page.properties['Archived?'])) continue;
    const links = readRelationIds(page.properties.Book);
    const asin = links.length === 1 ? asinByPageId.get(links[0]!) : undefined;
    if (!asin) continue; // no book, several books, or a hand-made book: we cannot tell whose it is
    const seen = fullyRead.get(asin);
    if (!seen) continue;
    active.set(asin, (active.get(asin) ?? 0) + 1);
    if (!seenAnywhere.has(readText(page.properties['Highlight ID']))) {
      const list = gone.get(asin) ?? [];
      list.push(page);
      gone.set(asin, list);
    }
  }

  const allActive = [...active.values()].reduce((a, b) => a + b, 0);
  const allGone = [...gone.values()].reduce((a, b) => a + b.length, 0);
  const batchLooksWrong = allActive > SMALL && allGone / allActive > MAX_SHARE;
  for (const [asin, pages] of gone) {
    const total = active.get(asin) ?? 0;
    const bookLooksWrong = total > SMALL && pages.length / total > MAX_SHARE;
    if (!options.force && (bookLooksWrong || batchLooksWrong)) {
      result.suspicious.push(asin);
      continue;
    }
    for (const page of pages) {
      signal?.throwIfAborted();
      await client.request('PATCH', `/v1/pages/${page.id}`, { properties: { 'Archived?': { checkbox: true } } }, { idempotent: true, signal });
      result.archived++;
    }
  }
  return result;
}
