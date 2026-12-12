import type { NotionClient } from './client.js';
import type { Page } from './props.js';

interface QueryResponse {
  results: Page[];
  has_more: boolean;
  next_cursor: string | null;
}

/** Read every page of a data source that matches `filter`. Reads are safe to retry. */
export async function queryAll(client: NotionClient, dataSourceId: string, filter?: unknown, signal?: AbortSignal): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    const res = await client.request<QueryResponse>(
      'POST',
      `/v1/data_sources/${dataSourceId}/query`,
      { page_size: 100, ...(filter ? { filter } : {}), ...(cursor ? { start_cursor: cursor } : {}) },
      { idempotent: true, signal },
    );
    pages.push(...res.results);
    if (!res.has_more) break;
    // A scan that cannot continue must fail: a partial list would look like rows had vanished.
    if (!res.next_cursor || res.next_cursor === cursor) throw new Error('Notion query did not give a usable next page cursor');
    cursor = res.next_cursor;
  } while (true);
  return pages;
}
