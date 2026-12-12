import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { HealthResponse } from '@marginalia/shared';
import { VERSION } from '../version.js';
import { type ApiEnv, type GuardOptions, guard } from './guard.js';
import { type BookRouteDeps, bookRoutes } from './books.js';
import { type RouteDeps, routes } from './routes.js';

const MAX_BODY = 256 * 1024;

export interface AppDeps extends GuardOptions {
  version?: string;
  /** Status, history, settings and imports. Left out in tests that only check access. */
  routes?: RouteDeps;
  /** Books and manual highlights. */
  books?: BookRouteDeps;
}

/** The API. Routes for status, history, settings and imports are added by their own modules. */
export function createApp(deps: AppDeps): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.use('*', guard(deps));

  // A cross-origin page can send a form post without a preflight. Requiring a JSON content
  // type on everything that changes state forces the preflight, which the guard answers
  // only for the owner's origin.
  app.use('*', async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    const type = (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') return c.json({ error: 'bad_request', detail: 'Content-Type must be application/json' }, 400);
    return next();
  });
  app.use('*', bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'bad_request', detail: 'Body too large' }, 413) }));

  // Used by the web app to show "connected" and "who you are".
  app.get('/v1/health', (c) => {
    const body: HealthResponse & { login: string } = { ok: true, version: deps.version ?? VERSION, login: c.get('login') };
    return c.json(body);
  });

  if (deps.routes) app.route('/', routes({ version: deps.version, ...deps.routes }));

  if (deps.books) app.route('/', bookRoutes(deps.books));

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    // Neither the client nor the log gets the message: it may contain page or highlight text.
    // The name and the stack frames are enough to find the place.
    const e = err instanceof Error ? err : new Error('non-error thrown');
    const frames = (e.stack ?? '').split('\n').filter((l) => l.trimStart().startsWith('at ')).slice(0, 5);
    console.error(`marginalia api error: ${/^\w{1,40}$/.test(e.name) ? e.name : 'Error'}\n${frames.join('\n')}`);
    return c.json({ error: 'internal_error' }, 500);
  });
  return app;
}
