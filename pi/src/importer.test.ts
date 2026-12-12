import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HistoryStore } from './history.js';
import { ImportBusyError, ImportFailure, Importer, type KindleReader, type KindleSnapshot, type NotionWriter } from './importer.js';

const empty: KindleSnapshot = { books: [], highlights: [], fullyRead: new Map() };

async function setup(reader: Partial<KindleReader> = {}, writer: Partial<NotionWriter> = {}, timeoutMs?: number) {
  const history = new HistoryStore(join(await mkdtemp(join(tmpdir(), 'marginalia-imp-')), 'history.json'));
  await history.load();
  const logged: unknown[] = [];
  const importer = new Importer({
    reader: { read: async () => empty, ...reader },
    writer: { write: async () => ({ added: 2, updated: 1, archived: 0 }), ...writer },
    history,
    timeoutMs,
    log: (_m, e) => logged.push(e),
  });
  return { importer, history, logged };
}

describe('Importer', () => {
  it('records a good import with its counts and trigger', async () => {
    const { importer, history } = await setup();
    const e = await importer.run('manual');
    expect(e).toMatchObject({ kind: 'import', ok: true, trigger: 'manual', added: 2, updated: 1, archived: 0 });
    expect(history.list().entries).toHaveLength(1);
  });

  it('records a failure with a safe reason, and keeps secrets out of it', async () => {
    const { importer, logged } = await setup({
      read: async () => {
        throw new Error('cookie session-id=SECRET123 failed on page text "my highlight"');
      },
    });
    const e = await importer.run('auto');
    expect(e.ok).toBe(false);
    expect(e.error).not.toMatch(/SECRET123|highlight/);
    expect(e.error).toBe('Unexpected error. See the service log.');
    expect(logged).toHaveLength(1);
  });

  it('does not trust the name of an error either', async () => {
    const { importer } = await setup({
      read: async () => {
        const err = new Error('x');
        err.name = 'Secret123';
        throw err;
      },
    });
    expect((await importer.run('auto')).error).not.toContain('Secret123');
  });

  it('passes the signal to the writer and waits for it to stop', async () => {
    const { importer } = await setup(
      {},
      {
        write: (_s, signal) =>
          new Promise((_, reject) => signal.addEventListener('abort', () => setTimeout(() => reject(new Error('stopped')), 10))),
      },
      20,
    );
    const e = await importer.run('auto');
    expect(e).toMatchObject({ ok: false, error: 'The import was stopped or took too long.' });
    expect(importer.status().running).toBe(false);
  });

  it('shows an ImportFailure message as written', async () => {
    const { importer, logged } = await setup({
      read: async () => {
        throw new ImportFailure('Amazon asked for a sign-in. Sign in again from the status page.');
      },
    });
    const e = await importer.run('auto');
    expect(e.error).toBe('Amazon asked for a sign-in. Sign in again from the status page.');
    expect(logged).toHaveLength(0);
  });

  it('refuses a second import while one is running', async () => {
    let release!: () => void;
    const gate = new Promise<KindleSnapshot>((r) => (release = () => r(empty)));
    const { importer, history } = await setup({ read: () => gate });
    const first = importer.run('auto');
    expect(importer.status()).toMatchObject({ running: true, trigger: 'auto' });
    await expect(importer.run('manual')).rejects.toBeInstanceOf(ImportBusyError);
    release();
    await first;
    expect(importer.status()).toEqual({ running: false });
    expect(history.list().entries).toHaveLength(1);
    await expect(importer.run('manual')).resolves.toMatchObject({ ok: true });
  });

  it('stops an import that hangs, and is usable afterwards', async () => {
    const { importer } = await setup(
      { read: (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) },
      {},
      20,
    );
    const e = await importer.run('auto');
    expect(e).toMatchObject({ ok: false, error: 'The import was stopped or took too long.' });
    expect(importer.status().running).toBe(false);
  });

  it('can be cancelled', async () => {
    const { importer } = await setup({
      read: (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    const p = importer.run('manual');
    importer.cancel();
    expect((await p).ok).toBe(false);
  });

  it('does not write to Notion after a read that was cancelled', async () => {
    let wrote = false;
    const { importer } = await setup(
      {
        read: async (signal) => {
          await new Promise((r) => setTimeout(r, 30));
          expect(signal.aborted).toBe(true);
          return empty;
        },
      },
      { write: async () => ((wrote = true), { added: 0, updated: 0, archived: 0 }) },
      5,
    );
    const e = await importer.run('auto');
    expect(e.ok).toBe(false);
    expect(wrote).toBe(false);
  });

  it('waits for the running import in whenIdle', async () => {
    let release!: () => void;
    const gate = new Promise<KindleSnapshot>((r) => (release = () => r(empty)));
    const { importer } = await setup({ read: () => gate });
    const run = importer.run('auto');
    let idle = false;
    void importer.whenIdle().then(() => (idle = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(idle).toBe(false);
    release();
    await run;
    await importer.whenIdle();
    expect(idle).toBe(true);
  });
});
