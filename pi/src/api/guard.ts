import type { MiddlewareHandler } from 'hono';

export interface GuardOptions {
  /** Tailscale logins allowed to use the API. Empty means nobody. */
  allowedLogins: readonly string[];
  /** Web app origins allowed by CORS (bare origins). */
  allowedOrigins: readonly string[];
}

export interface ApiEnv {
  Variables: { login: string };
}

const ALLOWED_METHODS = 'GET, POST, PATCH, OPTIONS';
const ALLOWED_HEADERS = 'Content-Type';
/** How long a browser may cache the answer to a preflight. */
const MAX_AGE = '600';

function json(status: number, error: string, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

/**
 * Lets only the owner's own web app call the API.
 *
 * - CORS: a request that names an Origin other than the allowed ones is refused. Allowed
 *   origins get the CORS headers, and the preflight is answered here, including Chrome's
 *   private-network check, because the page (on the internet) calls a Pi (on the tailnet).
 * - Identity: `tailscale serve` adds `Tailscale-User-Login` to requests that come through
 *   the tailnet. Anything without it, or with another login, is refused. The API listens
 *   on 127.0.0.1 only, so a request cannot reach it any other way than through serve
 *   (or from a process on the Pi itself).
 * - Responses are never cached.
 */
export function guard(options: GuardOptions): MiddlewareHandler<ApiEnv> {
  const origins = new Set(options.allowedOrigins);
  const logins = new Set(options.allowedLogins);

  return async (c, next) => {
    const origin = c.req.header('Origin');
    const originAllowed = origin !== undefined && origins.has(origin);
    const cors: Record<string, string> = originAllowed
      ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
      : { Vary: 'Origin' };

    if (origin !== undefined && !originAllowed) return json(403, 'origin_not_allowed', cors);

    if (c.req.method === 'OPTIONS') {
      // A preflight carries no body and is answered before the identity check.
      if (!originAllowed) return json(403, 'origin_not_allowed', cors);
      const headers: Record<string, string> = {
        ...cors,
        'Access-Control-Allow-Methods': ALLOWED_METHODS,
        'Access-Control-Allow-Headers': ALLOWED_HEADERS,
        'Access-Control-Max-Age': MAX_AGE,
        'Cache-Control': 'no-store',
      };
      if (c.req.header('Access-Control-Request-Private-Network') === 'true') {
        headers['Access-Control-Allow-Private-Network'] = 'true';
      }
      return new Response(null, { status: 204, headers });
    }

    const login = c.req.header('Tailscale-User-Login');
    if (!login || !logins.has(login)) {
      return json(403, login ? 'login_not_allowed' : 'not_on_tailnet', cors);
    }
    c.set('login', login);

    await next();
    for (const [k, v] of Object.entries(cors)) c.res.headers.set(k, v);
    c.res.headers.set('Cache-Control', 'no-store');
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
  };
}
