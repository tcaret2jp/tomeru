import type { NotionClient } from './client.js';

/** Notion formula for DB_Books "Source": derived from ASIN and ISBN. */
export const SOURCE_FORMULA = `ifs(
  !empty(prop("ASIN")) and !empty(prop("ISBN")), "Kindle・紙",
  !empty(prop("ASIN")), "Kindle",
  !empty(prop("ISBN")), "紙",
  ""
)`;

export const COLOR_OPTIONS = ['yellow', 'blue', 'pink', 'orange'] as const;

export interface DataSourceRef {
  booksDataSourceId: string;
  highlightsDataSourceId: string;
}

interface Property {
  id: string;
  name: string;
  type: string;
  relation?: { data_source_id?: string; dual_property?: { synced_property_name?: string } };
  rollup?: { relation_property_name?: string; function?: string };
}

interface DataSource {
  id: string;
  properties: Record<string, Property>;
}

/** The existing schema does not fit, and fixing it would change something the user made. */
export class SchemaConflictError extends Error {
  override name = 'SchemaConflictError';
}

const BOOK_TYPES: Record<string, string> = {
  Author: 'rich_text',
  Cover: 'files',
  ASIN: 'rich_text',
  ISBN: 'rich_text',
  Source: 'formula',
  'Updated At': 'last_edited_time',
  Tags: 'multi_select',
};
const HIGHLIGHT_TYPES: Record<string, string> = {
  Note: 'rich_text',
  Location: 'number',
  Page: 'number',
  Color: 'select',
  'Highlight ID': 'rich_text',
  'Archived?': 'checkbox',
  'Added At': 'created_time',
  Tags: 'multi_select',
};

/** Every conflict between what exists and what Marginalia needs, found before any write. */
function conflicts(books: DataSource, highlights: DataSource): string[] {
  const out: string[] = [];
  const check = (label: string, ds: DataSource, want: Record<string, string>, title: string, extra: Record<string, string>) => {
    const t = titleName(ds);
    if (t && t !== title && ds.properties[title]) out.push(`${label}: "${title}" exists as ${ds.properties[title]!.type} but the title is "${t}"`);
    for (const [name, type] of Object.entries({ ...want, ...extra })) {
      const p = ds.properties[name];
      if (p && p.type !== type) out.push(`${label}: "${name}" is ${p.type}, expected ${type}`);
    }
  };
  check('books', books, BOOK_TYPES, BOOK_TITLE, { Highlights: 'relation', 'Highlight Count': 'rollup' });
  check('highlights', highlights, HIGHLIGHT_TYPES, HIGHLIGHT_TITLE, { Book: 'relation' });
  const book = highlights.properties.Book;
  if (book && book.relation?.data_source_id !== books.id) out.push('highlights: "Book" relates to another data source');
  const hl = books.properties.Highlights;
  if (hl && hl.relation?.data_source_id !== highlights.id) out.push('books: "Highlights" relates to another data source');
  const count = books.properties['Highlight Count'];
  if (count && (count.rollup?.relation_property_name !== 'Highlights' || count.rollup?.function !== 'count')) {
    out.push('books: "Highlight Count" is not a count of "Highlights"');
  }
  return out;
}

type PropertyPatch = Record<string, unknown>;

const BOOK_TITLE = 'Title';
const HIGHLIGHT_TITLE = 'Text';

/** Properties DB_Books needs besides the title and the Highlights relation. */
function bookProperties(): PropertyPatch {
  return {
    Author: { rich_text: {} },
    Cover: { files: {} },
    ASIN: { rich_text: {} },
    ISBN: { rich_text: {} },
    Source: { formula: { expression: SOURCE_FORMULA } },
    'Updated At': { last_edited_time: {} },
    Tags: { multi_select: {} },
  };
}

/** Properties DB_Highlights needs besides the title and the Book relation. */
function highlightProperties(): PropertyPatch {
  return {
    Note: { rich_text: {} },
    Location: { number: { format: 'number' } },
    Page: { number: { format: 'number' } },
    Color: { select: { options: COLOR_OPTIONS.map((name) => ({ name })) } },
    'Highlight ID': { rich_text: {} },
    'Archived?': { checkbox: {} },
    'Added At': { created_time: {} },
    Tags: { multi_select: {} },
  };
}

async function get(client: NotionClient, id: string): Promise<DataSource> {
  return client.request<DataSource>('GET', `/v1/data_sources/${id}`);
}

/** Update a data source. */
async function patch(client: NotionClient, id: string, properties: PropertyPatch): Promise<DataSource> {
  // Not replayed automatically: if a rename committed but its reply was lost, a replay would
  // aim at the old name. A rerun of ensureSchema reconciles from the current state instead.
  return client.request<DataSource>('PATCH', `/v1/data_sources/${id}`, { properties });
}

function missing(ds: DataSource, wanted: PropertyPatch): PropertyPatch {
  const out: PropertyPatch = {};
  for (const [name, def] of Object.entries(wanted)) if (!ds.properties[name]) out[name] = def;
  return out;
}

/** Find the title property's current name. */
function titleName(ds: DataSource): string | undefined {
  return Object.values(ds.properties).find((p) => p.type === 'title')?.name;
}

export interface EnsureSchemaResult {
  changed: string[];
}

/**
 * Bring DB_Books and DB_Highlights to the shape in the requirements. Safe to
 * run again: it only adds what is missing and never removes or changes a
 * property the user added themselves.
 */
export async function ensureSchema(client: NotionClient, ids: DataSourceRef): Promise<EnsureSchemaResult> {
  const changed: string[] = [];
  let books = await get(client, ids.booksDataSourceId);
  let highlights = await get(client, ids.highlightsDataSourceId);

  if (ids.booksDataSourceId === ids.highlightsDataSourceId) {
    throw new SchemaConflictError('books and highlights must be different data sources');
  }
  // Refuse before the first write if anything of the user's is in the way.
  const found = conflicts(books, highlights);
  if (found.length > 0) throw new SchemaConflictError(`Cannot set up the databases:\n- ${found.join('\n- ')}`);

  // 1. Title names.
  const bt = titleName(books);
  if (bt && bt !== BOOK_TITLE) {
    books = await patch(client, books.id, { [bt]: { name: BOOK_TITLE } });
    changed.push(`books: ${bt} → ${BOOK_TITLE}`);
  }
  const ht = titleName(highlights);
  if (ht && ht !== HIGHLIGHT_TITLE) {
    highlights = await patch(client, highlights.id, { [ht]: { name: HIGHLIGHT_TITLE } });
    changed.push(`highlights: ${ht} → ${HIGHLIGHT_TITLE}`);
  }

  // 2. Plain properties.
  const bookAdd = missing(books, bookProperties());
  if (Object.keys(bookAdd).length > 0) {
    books = await patch(client, books.id, bookAdd);
    changed.push(...Object.keys(bookAdd).map((n) => `books: + ${n}`));
  }
  const highlightAdd = missing(highlights, highlightProperties());
  if (Object.keys(highlightAdd).length > 0) {
    highlights = await patch(client, highlights.id, highlightAdd);
    changed.push(...Object.keys(highlightAdd).map((n) => `highlights: + ${n}`));
  }

  // 3. The two-way relation: Highlights.Book <-> Books.Highlights.
  if (!highlights.properties.Book) {
    highlights = await patch(client, highlights.id, {
      Book: { relation: { data_source_id: books.id, dual_property: {} } },
    });
    changed.push('highlights: + Book (relation)');
    books = await get(client, books.id);
  }
  // Whenever Book exists, make sure its other side is called "Highlights" (this also repairs a
  // run that stopped between creating the relation and renaming it).
  const dual = highlights.properties.Book?.relation?.dual_property?.synced_property_name;
  if (dual && dual !== 'Highlights') {
    if (books.properties.Highlights) {
      throw new SchemaConflictError(`books: "Highlights" is taken, so "${dual}" cannot be renamed to it`);
    }
    if (books.properties[dual]?.type === 'relation') {
      books = await patch(client, books.id, { [dual]: { name: 'Highlights' } });
      changed.push('books: + Highlights (relation)');
    }
  }

  // 4. Highlight Count: a rollup that counts the related highlights.
  if (books.properties.Highlights && !books.properties['Highlight Count']) {
    books = await patch(client, books.id, {
      'Highlight Count': {
        rollup: { relation_property_name: 'Highlights', rollup_property_name: HIGHLIGHT_TITLE, function: 'count' },
      },
    });
    changed.push('books: + Highlight Count (rollup)');
  }

  return { changed };
}
