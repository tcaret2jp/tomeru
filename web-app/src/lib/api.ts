import type {
  ApiError, ArchivedResponse, BookSummary, BooksResponse, HealthResponse, HistoryResponse,
  ImportStartedResponse, NewHighlightRequest, NewHighlightResponse, Settings, StatusResponse,
} from '@marginalia/shared';

/** Why a call failed, in the terms the screens use. */
export class ApiFailure extends Error {
  override name = 'ApiFailure';
  constructor(
    /** unreachable: no answer (off the tailnet, Pi down, or this page's origin is not allowed). */
    readonly kind: 'unreachable' | 'denied' | 'busy' | 'bad_request' | 'server',
    readonly detail?: string,
  ) {
    super(kind);
  }
}

export function normalizeBase(input: string): string | undefined {
  try {
    const u = new URL(input.trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname !== '/') return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

export class PiClient {
  constructor(
    readonly base: string,
    private readonly doFetch: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(this.base + path, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        credentials: 'omit',
      });
    } catch {
      throw new ApiFailure('unreachable');
    }
    const data = (await res.json().catch(() => undefined)) as (T & Partial<ApiError>) | undefined;
    if (res.ok) {
      if (data === undefined) throw new ApiFailure('server');
      return data;
    }
    const code = data?.error;
    if (res.status === 403 || code === 'not_on_tailnet' || code === 'login_not_allowed' || code === 'origin_not_allowed') {
      throw new ApiFailure('denied', code);
    }
    if (res.status === 409 || res.status === 429 || code === 'busy') throw new ApiFailure('busy', data?.detail);
    if (res.status >= 400 && res.status < 500) throw new ApiFailure('bad_request', data?.detail);
    throw new ApiFailure('server');
  }

  health() { return this.call<HealthResponse>('GET', '/v1/health'); }
  status() { return this.call<StatusResponse>('GET', '/v1/status'); }
  history(opts: { limit?: number; before?: string } = {}) {
    const q = new URLSearchParams();
    if (opts.limit) q.set('limit', String(opts.limit));
    if (opts.before) q.set('before', opts.before);
    return this.call<HistoryResponse>('GET', `/v1/history${q.size ? `?${q}` : ''}`);
  }
  settings() { return this.call<Settings>('GET', '/v1/settings'); }
  saveSettings(patch: unknown) { return this.call<Settings>('PATCH', '/v1/settings', patch); }
  checkUpdate() { return this.call<{ latest: string | null }>('POST', '/v1/update/check', {}); }
  startUpdate() { return this.call<ImportStartedResponse>('POST', '/v1/update', {}); }
  importNow() { return this.call<ImportStartedResponse>('POST', '/v1/import', {}); }
  async books(q = ''): Promise<BookSummary[]> {
    return (await this.call<BooksResponse>('GET', `/v1/books?q=${encodeURIComponent(q)}`)).books;
  }
  async addBook(b: { title: string; author?: string; isbn?: string }): Promise<BookSummary> {
    return (await this.call<BooksResponse>('POST', '/v1/books', b)).books[0]!;
  }
  addHighlight(h: NewHighlightRequest) { return this.call<NewHighlightResponse>('POST', '/v1/highlights', h); }
  undoHighlight(id: string) { return this.call<ArchivedResponse>('POST', `/v1/highlights/${encodeURIComponent(id)}/archive`, {}); }
}
