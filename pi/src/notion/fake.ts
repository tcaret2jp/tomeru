import type { NotionClient } from './client.js';
import type { Page } from './props.js';

/** An in-memory Notion for tests: two data sources, query/create/update pages. */
export class FakeNotion {
  readonly sources = new Map<string, Page[]>();
  readonly log: Array<{ method: string; path: string; body?: any }> = [];
  failNext?: { match: RegExp; error: Error };
  private n = 0;

  /** Real Notion page IDs are UUIDs. */
  private nextId(): string {
    return `00000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`;
  }

  constructor(...sourceIds: string[]) {
    for (const id of sourceIds) this.sources.set(id, []);
  }

  readonly client = {
    request: async (method: string, path: string, body?: any) => {
      this.log.push({ method, path, body });
      if (this.failNext?.match.test(`${method} ${path}`)) {
        const { error } = this.failNext;
        this.failNext = undefined;
        throw error;
      }
      let m = path.match(/^\/v1\/data_sources\/([^/]+)\/query$/);
      if (m) {
        let pages = this.sources.get(m[1]!)!;
        const f = body?.filter;
        if (f?.rich_text?.is_not_empty) {
          pages = pages.filter((p) => (p.properties[f.property]?.rich_text ?? []).some((t) => t.plain_text !== ''));
        }
        const start = body?.start_cursor ? Number(body.start_cursor) : 0;
        const size = body?.page_size ?? 100;
        const slice = pages.slice(start, start + size);
        const more = start + size < pages.length;
        return JSON.parse(JSON.stringify({ results: slice, has_more: more, next_cursor: more ? String(start + size) : null }));
      }
      if (method === 'POST' && path === '/v1/pages') {
        const page: Page = { id: this.nextId(), properties: this.toRead(body.properties) };
        this.sources.get(body.parent.data_source_id)!.push(page);
        return JSON.parse(JSON.stringify(page));
      }
      m = path.match(/^\/v1\/pages\/([^/]+)$/);
      if (method === 'GET' && m) {
        for (const [src, pages] of this.sources) {
          const found = pages.find((p) => p.id === m![1]);
          if (found) return JSON.parse(JSON.stringify({ ...found, parent: { type: 'data_source_id', data_source_id: src } }));
        }
        const { NotionError } = await import('./client.js');
        throw new NotionError('not found', 404, 'object_not_found');
      }
      if (method === 'PATCH' && m) {
        const page = [...this.sources.values()].flat().find((p) => p.id === m![1])!;
        Object.assign(page.properties, this.toRead(body.properties));
        return JSON.parse(JSON.stringify(page));
      }
      throw new Error(`FakeNotion: unhandled ${method} ${path}`);
    },
  } as unknown as NotionClient;

  /** Convert write-format properties to the read format Notion returns. */
  private toRead(props: Record<string, any>): Page['properties'] {
    const out: Page['properties'] = {};
    for (const [name, v] of Object.entries(props)) {
      const plain = (a: any[]) => a.map((t) => ({ plain_text: t.text.content }));
      if (v.title) out[name] = { type: 'title', title: plain(v.title) };
      else if (v.rich_text) out[name] = { type: 'rich_text', rich_text: plain(v.rich_text) };
      else if ('number' in v) out[name] = { type: 'number', number: v.number };
      else if ('select' in v) out[name] = { type: 'select', select: v.select };
      else if ('checkbox' in v) out[name] = { type: 'checkbox', checkbox: v.checkbox };
      else if (v.relation) out[name] = { type: 'relation', relation: v.relation };
      else if (v.files) out[name] = { type: 'files', files: v.files };
    }
    return out;
  }

  /** Add a row as a person would: only the properties given. */
  addRow(sourceId: string, properties: Record<string, any>): Page {
    const page: Page = { id: this.nextId(), properties: this.toRead(properties) };
    this.sources.get(sourceId)!.push(page);
    return page;
  }

  writes(): number {
    return this.log.filter((l) => l.method !== 'GET' && !l.path.endsWith('/query')).length;
  }
}
