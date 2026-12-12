import { Hono } from 'hono';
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
  /** Present when this install can update itself. */
  updates?: { available: () => string | null; check: () => Promise<string | null>; apply: () => Promise<void> };
}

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
      update: deps.updates?.available() ? { latest: deps.updates.available()! } : null,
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

  // Look for a newer release now.
  r.post('/v1/update/check', async (c) => {
    if (!deps.updates) return c.json({ error: 'not_found' } satisfies ApiError, 404);
    try {
      const latest = await deps.updates.check();
      return c.json({ latest });
    } catch {
      return c.json({ error: 'internal_error', detail: 'Could not reach GitHub' } satisfies ApiError, 502 as 500);
    }
  });

  // Install the newer release. The service restarts when it switches, so the reply comes first.
  r.post('/v1/update', (c) => {
    if (!deps.updates?.available()) return c.json({ error: 'bad_request', detail: 'No newer version' } satisfies ApiError, 400);
    if (deps.importer.status().running) return c.json({ error: 'busy', detail: 'An import is running. Try again when it is done.' } satisfies ApiError, 409);
    deps.updates.apply().catch(() => console.error('marginalia: manual update failed'));
    return c.json({ started: true } satisfies ImportStartedResponse, 202);
  });

  return r;
}
