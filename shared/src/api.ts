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
}
