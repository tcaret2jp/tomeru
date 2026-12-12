import { type AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { createApp } from './api/app.js';
import type { Config } from './config.js';
import { HistoryStore } from './history.js';
import { type KindleReader, Importer, ImportFailure } from './importer.js';
import { NotionClient } from './notion/client.js';
import { createNotionWriter } from './notion-writer.js';
import { Scheduler } from './scheduler.js';
import { SettingsStore } from './settings.js';
import { VERSION } from './version.js';

export interface ServiceOptions {
  config: Config;
  notionToken: string;
  /** Where settings.json and history.json live. */
  stateDir: string;
  /** Reads Kindle. Until the browser reader exists, imports fail with a clear reason. */
  reader?: KindleReader;
  /** Overrides config.port (tests use 0). */
  port?: number;
  log?: (message: string, err?: unknown) => void;
}

export interface RunningService {
  /** The port the API listens on (on 127.0.0.1). */
  port: number;
  /** Stop taking requests and timers, stop the running import, and wait for it to end. */
  stop(): Promise<void>;
}

const notReady: KindleReader = {
  async read() {
    throw new ImportFailure('Reading Kindle is not set up yet.');
  },
};

/** How long to wait for a running import to wind down on shutdown. */
const STOP_WAIT_MS = 10_000;
/** How long a request may take to finish on shutdown before its connection is cut. */
const HTTP_DRAIN_MS = 3_000;

/** Build and start everything. The API listens on 127.0.0.1 only. */
export async function startService(opts: ServiceOptions): Promise<RunningService> {
  const log = opts.log ?? ((m, e) => console.error(`marginalia: ${m}`, e === undefined ? '' : (e as Error)?.name ?? ''));
  const { join } = await import('node:path');
  const settings = new SettingsStore(join(opts.stateDir, 'settings.json'));
  const history = new HistoryStore(join(opts.stateDir, 'history.json'));
  await Promise.all([settings.load(), history.load()]);

  const client = new NotionClient({ token: opts.notionToken });
  const importer = new Importer({
    reader: opts.reader ?? notReady,
    writer: createNotionWriter(client, () => settings.get().notion),
    history,
    log: (m, e) => log(m, e),
  });
  const scheduler = new Scheduler({
    frequency: () => settings.get().importFrequency,
    lastAttemptAt: () => {
      const last = history.lastImport();
      return last ? Date.parse(last.at) : undefined;
    },
    run: (trigger) => importer.run(trigger),
    log: (m, e) => log(m, e),
  });

  const app = createApp({
    allowedLogins: opts.config.allowedLogins,
    allowedOrigins: opts.config.allowedOrigins,
    version: VERSION,
    routes: {
      settings,
      history,
      importer,
      next: () => scheduler.next(),
      amazon: () => 'unknown',
      changed: () => scheduler.reschedule(),
    },
    books: { client, targets: () => settings.get().notion },
  });

  const server = await new Promise<Server>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: opts.port ?? opts.config.port, hostname: '127.0.0.1' }, () => resolve(s as Server));
    s.once('error', reject);
  });
  scheduler.start();

  let stopping: Promise<void> | undefined;
  return {
    port: (server.address() as AddressInfo).port,
    stop() {
      stopping ??= (async () => {
        scheduler.stop();
        // Stop the import first: it is what takes time, and systemd's limit is already running.
        importer.cancel();
        const closed = new Promise<void>((r) => server.close(() => r()));
        server.closeIdleConnections?.();
        // A request still in flight must not hold up the shutdown.
        const force = setTimeout(() => server.closeAllConnections?.(), HTTP_DRAIN_MS);
        await closed;
        clearTimeout(force);
        // An import started by a request that was already in flight when we began.
        importer.cancel();
        await Promise.race([importer.whenIdle(), new Promise((r) => setTimeout(r, STOP_WAIT_MS).unref())]);
      })();
      return stopping;
    },
  };
}
