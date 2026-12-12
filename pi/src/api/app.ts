import { Hono } from 'hono';
import type { HealthResponse } from '@marginalia/shared';
import { VERSION } from '../version.js';
import { type ApiEnv, type GuardOptions, guard } from './guard.js';
import { type RouteDeps, routes } from './routes.js';

export interface AppDeps extends GuardOptions {
  version?: string;
  /** Status, history, settings and imports. Left out in tests that only check access. */
  routes?: RouteDeps;
}

/** The API. Routes for status, history, settings and imports are added by their own modules. */
export function createApp(deps: AppDeps): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  app.use('*', guard(deps));

  // Used by the web app to show "connected" and "who you are".
  app.get('/v1/health', (c) => {
    const body: HealthResponse & { login: string } = { ok: true, version: deps.version ?? VERSION, login: c.get('login') };
    return c.json(body);
  });

  if (deps.routes) app.route('/', routes({ version: deps.version, ...deps.routes }));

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
