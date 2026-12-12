import type { ImportEntry, HistoryEntry } from './history.js';

/** The API version both sides agree on. Bump on breaking changes. */
export type ApiVersion = 1;

export interface HealthResponse {
  ok: true;
  version: string;
  /** The Tailscale login the Pi saw, shown as "connected as". */
  login: string;
}

/** Why the API said no. Shown on the connection screen. */
export type ApiErrorCode =
  | 'not_on_tailnet'
  | 'login_not_allowed'
  | 'origin_not_allowed'
  | 'not_found'
  | 'bad_request'
  | 'busy'
  | 'internal_error';

export interface ApiError {
  error: ApiErrorCode;
  /** A short explanation written for the owner. Never contains secrets or highlight text. */
  detail?: string;
}

export type AmazonState = 'unknown' | 'signed_in' | 'needs_login';

export type NextImportReason = 'off' | 'interval' | 'daily' | 'after-quiet-hours' | 'overdue';

export interface StatusResponse {
  version: string;
  /** Epoch-free: ISO 8601 strings. */
  importing: { running: false } | { running: true; trigger: 'auto' | 'manual'; startedAt: string };
  next: { at: string | null; reason: NextImportReason };
  lastImport: ImportEntry | null;
  lastSuccessfulImportAt: string | null;
  amazon: AmazonState;
  /** Set when a newer release exists. Filled in by the auto-update feature. */
  update?: { latest: string } | null;
}

export interface HistoryResponse {
  entries: HistoryEntry[];
  hasMore: boolean;
}

export interface ImportStartedResponse {
  started: true;
}

/** A row of DB_Books, as the "add a highlight" page needs it. */
export interface BookSummary {
  /** The Notion page ID. Use it as `bookId` when adding a highlight. */
  id: string;
  title: string;
  author: string;
  isbn: string;
  /** Kindle, paper, both, or empty: same as the Source property in Notion. */
  source: 'Kindle' | '紙' | 'Kindle・紙' | '';
}

export interface BooksResponse {
  books: BookSummary[];
}

export interface NewBookRequest {
  title: string;
  author?: string;
  isbn?: string;
}

export interface NewHighlightRequest {
  bookId: string;
  text: string;
  page?: number;
  note?: string;
  tags?: string[];
  /** A random ID the page makes per tap. Sending it again returns the first result instead of adding twice. */
  clientId?: string;
}

export interface NewHighlightResponse {
  /** The Notion page ID of the new highlight. */
  id: string;
  /** True when this clientId had already been saved. */
  duplicate: boolean;
}

export interface ArchivedResponse {
  archived: true;
}
