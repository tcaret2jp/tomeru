import { type AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { createApp } from './api/app.js';
import type { Config } from './config.js';
import { HistoryStore } from './history.js';
import { type KindleReader, Importer } from './importer.js';
import { NotionClient } from './notion/client.js';
import { createNotionWriter } from './notion-writer.js';
import { Scheduler } from './scheduler.js';
import { SettingsStore } from './settings.js';
import { VERSION } from './version.js';
import { Updater, canUpdate } from './update/updater.js';
import { execFile } from 'node:child_process';
import { readAmazonCredentials } from './kindle/onepassword.js';
import { AmazonSession, playwrightLauncher, profileDirIn } from './kindle/session.js';
import { createNotebookReader } from './kindle/reader.js';

export interface ServiceOptions {
  config: Config;
  notionToken: string;
  /** Where settings.json and history.json live. */
  stateDir: string;
  /** Reads Kindle. Defaults to the notebook page read with the saved Amazon session; tests pass a fake. */
  reader?: KindleReader;
  /** ~/.local/share/tomeru (holds `current` and `releases/`). Self-update is off when it is not set. */
  appRoot?: string;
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

/** How long to wait for a running import to wind down on shutdown. */
const STOP_WAIT_MS = 10_000;
/** How long a request may take to finish on shutdown before its connection is cut. */
const HTTP_DRAIN_MS = 3_000;

/** Build and start everything. The API listens on 127.0.0.1 only. */
export async function startService(opts: ServiceOptions): Promise<RunningService> {
  const log = opts.log ?? ((m, e) => console.error(`tomeru: ${m}`, e === undefined ? '' : (e as Error)?.name ?? ''));
  const { join } = await import('node:path');
  const settings = new SettingsStore(join(opts.stateDir, 'settings.json'));
  const history = new HistoryStore(join(opts.stateDir, 'history.json'));
  await Promise.all([settings.load(), history.load()]);

  const op = opts.config.onePassword;
  const amazon = new AmazonSession(playwrightLauncher(profileDirIn(opts.stateDir), opts.config.chromiumPath), (m, e) => log(m, e), Date.now, op && (() => readAmazonCredentials(op)), join(opts.stateDir, 'amazon-autologin.json'));
  const client = new NotionClient({ token: opts.notionToken });
  const importer = new Importer({
    reader: opts.reader ?? createNotebookReader({ session: amazon }),
    writer: createNotionWriter(client, () => settings.get().notion),
    history,
    log: (m, e) => log(m, e),
  });
  const scheduler = new Scheduler({
    frequency: () => settings.get().importFrequency,
    lastAttemptAt: () => {
      const last = history.lastAutoImport();
      return last ? Date.parse(last.at) : undefined;
    },
    run: (trigger) => importer.run(trigger),
    log: (m, e) => log(m, e),
  });

  let updater: Updater | undefined;
  let updateTimer: ReturnType<typeof setInterval> | undefined;
  if (opts.appRoot && (await canUpdate(opts.appRoot))) {
    updater = new Updater({
      root: opts.appRoot, version: VERSION, history,
      extract: (archive, dir) => new Promise((res, rej) => execFile('tar', ['-xzf', archive, '-C', dir, '--no-same-owner', '--no-same-permissions'], (e) => (e ? rej(new Error('extract failed')) : res()))),
      quiesce: async () => { scheduler.stop(); await importer.whenIdle(); },
      restart: () => process.kill(process.pid, 'SIGTERM'),
      log: (m) => log(m),
    });
  }

  const app = createApp({
    allowedLogins: opts.config.allowedLogins,
    allowedOrigins: opts.config.allowedOrigins,
    version: VERSION,
    routes: {
      settings,
      history,
      importer,
      next: () => scheduler.next(),
      amazon: () => amazon.state(),
      changed: () => scheduler.reschedule(),
      updates: updater && { available: () => updater!.available(), check: () => updater!.check(), apply: () => updater!.apply('manual') },
    },
    books: { client, targets: () => settings.get().notion },
  });

  const server = await new Promise<Server>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: opts.port ?? opts.config.port, hostname: '127.0.0.1' }, () => resolve(s as Server));
    s.once('error', reject);
  });
  scheduler.start();
  // Is the saved Amazon login still good? Soon after start, then every 6 hours; every 10 minutes
  // while it is gone, so signing in again with `login` is noticed without a restart.
  const amazonCheck = () => void amazon.checkIfDue(6 * 3_600_000, 10 * 60_000);
  const amazonFirst = setTimeout(amazonCheck, 20_000);
  const amazonTimer = setInterval(amazonCheck, 60_000);
  amazonFirst.unref();
  amazonTimer.unref();
  if (updater) {
    const up = updater;
    // After an update: count this start, or go back if the new version keeps failing.
    if (await up.onStartup()) return { port: (server.address() as AddressInfo).port, stop: async () => {} };
    // Check now and every 6 hours; install at once when it is not in the middle of an import.
    const tick = async () => {
      try {
        if ((await up.check()) && !importer.status().running) await up.apply('auto');
      } catch { /* history has the reason for a failed install; a failed check is retried next time */ }
    };
    setTimeout(() => void tick(), 30_000).unref();
    updateTimer = setInterval(() => void tick(), 6 * 3_600_000);
    updateTimer.unref();
  }

  let stopping: Promise<void> | undefined;
  return {
    port: (server.address() as AddressInfo).port,
    stop() {
      stopping ??= (async () => {
        scheduler.stop();
        clearTimeout(amazonFirst);
        clearInterval(amazonTimer);
        const amazonClosed = amazon.close();
        if (updateTimer) clearInterval(updateTimer);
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
        await Promise.race([Promise.all([importer.whenIdle(), amazonClosed]), new Promise((r) => setTimeout(r, STOP_WAIT_MS).unref())]);
      })();
      return stopping;
    },
  };
}
