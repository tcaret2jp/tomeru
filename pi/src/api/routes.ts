import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AmazonState, ApiError, HistoryResponse, ImportStartedResponse, Settings, StatusResponse } from '@marginalia/shared';
import type { HistoryStore } from '../history.js';
import { ImportBusyError, type Importer } from '../importer.js';
import type { NextRun } from '../schedule.js';
import { SettingsError, type SettingsStore } from '../settings.js';
import { VERSION } from '../version.js';
import type { ApiEnv } from './guard.js';

export interface RouteDeps {
  settings: SettingsStore;
  history: HistoryStore;
  importer: Importer;
  next: () => NextRun;
  amazon: () => AmazonState;
  /** Called after the settings or the history changed, so the timer is recalculated. */
  changed: () => void;
  version?: string;
}

const MAX_BODY = 8 * 1024;

function bad(c: { json: (b: ApiError, s: 400) => Response }, detail: string): Response {
  return c.json({ error: 'bad_request', detail }, 400);
}

function intParam(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,6}$/.test(value)) throw new SettingsError(`"${name}" must be a whole number`);
  const n = Number(value);
  if (n < min || n > max) throw new SettingsError(`"${name}" must be from ${min} to ${max}`);
  return n;
}

/** Status, history, settings and "import now". */
export function routes(deps: RouteDeps): Hono<ApiEnv> {
  const r = new Hono<ApiEnv>();

  // A cross-origin page can send a form post without a preflight. Requiring a JSON content
  // type on everything that changes state forces the preflight, which the guard answers
  // only for the owner's origin.
  r.use('*', async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    const type = (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') return bad(c, 'Content-Type must be application/json');
    return next();
  });
  r.use('*', bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'bad_request', detail: 'Body too large' } satisfies ApiError, 413) }));

  r.get('/v1/status', (c) => {
    const next = deps.next();
    const last = deps.history.lastImport();
    const lastOk = deps.history.lastSuccessfulImport();
    const body: StatusResponse = {
      version: deps.version ?? VERSION,
      importing: deps.importer.status(),
      next: { at: next.at === undefined ? null : new Date(next.at).toISOString(), reason: next.reason },
      lastImport: last ?? null,
      lastSuccessfulImportAt: lastOk?.at ?? null,
      amazon: deps.amazon(),
    };
    return c.json(body);
  });

  r.get('/v1/history', (c) => {
    try {
      const limit = intParam(c.req.query('limit'), 'limit', 1, 500);
      const before = c.req.query('before');
      if (before !== undefined && (before.length === 0 || before.length > 100)) throw new SettingsError('"before" is not an id');
      const body: HistoryResponse = deps.history.list({ limit, before });
      return c.json(body);
    } catch (err) {
      if (err instanceof SettingsError) return bad(c, err.message);
      throw err;
    }
  });

  r.get('/v1/settings', (c) => c.json(deps.settings.get() satisfies Settings));

  r.patch('/v1/settings', async (c) => {
    let patch: unknown;
    try {
      patch = await c.req.json();
    } catch {
      return bad(c, 'The body is not valid JSON');
    }
    try {
      const saved = await deps.settings.update(patch);
      deps.changed();
      return c.json(saved satisfies Settings);
    } catch (err) {
      if (err instanceof SettingsError) return bad(c, err.message);
      throw err;
    }
  });

  r.post('/v1/import', (c) => {
    if (deps.importer.status().running) return c.json({ error: 'busy', detail: 'An import is already running' } satisfies ApiError, 409);
    // Run in the background: the page watches the status. A failure is in the history.
    deps.importer
      .run('manual')
      .catch((err) => {
        if (!(err instanceof ImportBusyError)) console.error('marginalia: manual import crashed');
      })
      .finally(() => deps.changed())
      .catch(() => console.error('marginalia: could not reschedule after a manual import'));
    return c.json({ started: true } satisfies ImportStartedResponse, 202);
  });

  return r;
}
