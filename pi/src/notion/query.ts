import type { NotionClient } from './client.js';
import type { Page } from './props.js';

interface QueryResponse {
  results: Page[];
  has_more: boolean;
  next_cursor: string | null;
}

/** Read every page of a data source that matches `filter`. Reads are safe to retry. */
export async function queryAll(client: NotionClient, dataSourceId: string, filter?: unknown): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    const res = await client.request<QueryResponse>(
      'POST',
      `/v1/data_sources/${dataSourceId}/query`,
      { page_size: 100, ...(filter ? { filter } : {}), ...(cursor ? { start_cursor: cursor } : {}) },
      { idempotent: true },
    );
    pages.push(...res.results);
    cursor = res.has_more && res.next_cursor ? res.next_cursor : undefined;
  } while (cursor);
  return pages;
}
