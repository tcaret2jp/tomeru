import type { ImportEntry, HistoryEntry } from './history.js';

/** The API version both sides agree on. Bump on breaking changes. */
export type ApiVersion = 1;

export interface HealthResponse {
  ok: true;
  version: string;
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
}

export interface HistoryResponse {
  entries: HistoryEntry[];
  hasMore: boolean;
}

export interface ImportStartedResponse {
  started: true;
}
