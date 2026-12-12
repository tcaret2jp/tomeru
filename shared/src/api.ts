/** The API version both sides agree on. Bump on breaking changes. */
export type ApiVersion = 1;

export interface HealthResponse {
  ok: true;
  version: string;
}
