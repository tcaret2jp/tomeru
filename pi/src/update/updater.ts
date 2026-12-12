import { createHash } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HistoryStore } from '../history.js';
import { compareVersions, parseTag } from './versions.js';

export const REPO = 'tcaret2jp/Marginalia';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MAX_ARCHIVE = 200 * 1024 * 1024;
/** The new version must run this long before the update counts as good. */
export const HEALTHY_MS = 60_000;
/** Starts allowed for a new version before going back to the old one (counted by deploy/guard.mjs). */
export const MAX_STARTS = 3;

export interface Release { tag: string; archiveUrl: string; sha256Url: string }

export interface UpdaterDeps {
  /** ~/.local/share/marginalia: holds `current` (symlink) and `releases/`. */
  root: string;
  version: string;
  history: HistoryStore;
  fetch?: typeof fetch;
  /** Unpacks a .tar.gz into a directory. */
  extract: (archive: string, dir: string) => Promise<void>;
  /** Resolves when no import is running; stops the scheduler first. */
  quiesce: () => Promise<void>;
  /** Ends the process so systemd starts the new version. */
  restart: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  log?: (message: string) => void;
}

interface Pending { id: string; from: string; fromDir: string; to: string; toDir: string; trigger: 'auto' | 'manual'; starts: number }

export class UpdateError extends Error {
  override name = 'UpdateError';
}

const marker = (root: string) => join(root, 'update-pending.json');
const rolledBackFile = (root: string) => join(root, 'update-rolledback.json');

async function writeAtomic(path: string, text: string): Promise<void> {
  await writeFile(`${path}.tmp`, text, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

export class Updater {
  private latest: Release | undefined;
  private busy = false;
  private readonly doFetch: typeof fetch;

  constructor(private readonly d: UpdaterDeps) {
    this.doFetch = d.fetch ?? ((...a) => fetch(...a));
  }

  /** The newer version, if one is known from the last check. */
  available(): string | null {
    return this.latest && compareVersions(this.latest.tag, this.d.version) > 0 ? this.latest.tag : null;
  }

  /** Ask GitHub for the latest release. Anything unexpected is treated as "no update". */
  async check(): Promise<string | null> {
    const res = await this.doFetch(API, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new UpdateError(`release check failed (${res.status})`);
    const j = (await res.json()) as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: { name?: unknown; browser_download_url?: unknown }[] };
    if (typeof j.tag_name !== 'string' || !parseTag(j.tag_name) || j.draft === true || j.prerelease === true) { this.latest = undefined; return null; }
    const find = (name: string) => {
      const a = j.assets?.find((x) => x.name === name);
      return typeof a?.browser_download_url === 'string' && a.browser_download_url === `${DOWNLOAD_PREFIX}${j.tag_name}/${name}` ? a.browser_download_url : undefined;
    };
    const archiveUrl = find(`marginalia-${j.tag_name}.tar.gz`), sha256Url = find(`marginalia-${j.tag_name}.tar.gz.sha256`);
    this.latest = archiveUrl && sha256Url ? { tag: j.tag_name, archiveUrl, sha256Url } : undefined;
    return this.available();
  }

  private async download(url: string, max: number): Promise<Buffer> {
    if (!url.startsWith(DOWNLOAD_PREFIX)) throw new UpdateError('unexpected download address');
    const res = await this.doFetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new UpdateError(`download failed (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new UpdateError('download too large');
    return buf;
  }

  /** Install the version found by check(), switch to it and restart. Resolves only if it did not switch. */
  async apply(trigger: 'auto' | 'manual'): Promise<void> {
    const rel = this.latest;
    if (!rel || !this.available()) throw new UpdateError('no newer version');
    if (this.busy) throw new UpdateError('an update is already running');
    this.busy = true;
    try {
      await this.d.quiesce();
      const tmp = join(this.d.root, 'releases', `${rel.tag}.tmp`);
      const dir = join(this.d.root, 'releases', rel.tag);
      await rm(tmp, { recursive: true, force: true });
      await mkdir(tmp, { recursive: true });
      const archive = join(tmp, 'archive.tar.gz');
      const data = await this.download(rel.archiveUrl, MAX_ARCHIVE);
      const want = (await this.download(rel.sha256Url, 4096)).toString('utf8').trim().split(/\s+/)[0]?.toLowerCase();
      if (!want || !/^[0-9a-f]{64}$/.test(want) || createHash('sha256').update(data).digest('hex') !== want) throw new UpdateError('checksum does not match');
      await writeFile(archive, data);
      const unpacked = join(tmp, 'app');
      await mkdir(unpacked);
      await this.d.extract(archive, unpacked);
      const entry = join(unpacked, 'pi', 'dist', 'main.js');
      const st = await lstat(entry).catch(() => undefined);
      const real = await realpath(entry).catch(() => '');
      if (!st?.isFile() || !real.startsWith(`${await realpath(unpacked)}/`)) throw new UpdateError('the release has no pi/dist/main.js');
      await rm(dir, { recursive: true, force: true });
      await rename(unpacked, dir);
      await rm(tmp, { recursive: true, force: true });

      const link = join(this.d.root, 'current');
      const fromDir = await readlink(link).catch(() => { throw new UpdateError('current is not a symlink'); });
      const pending: Pending = { id: randomBytes(8).toString('hex'), from: this.d.version, fromDir, to: rel.tag, toDir: dir, trigger, starts: 0 };
      await writeAtomic(marker(this.d.root), JSON.stringify(pending));
      await this.switchTo(dir);
      this.d.log?.(`updated to ${rel.tag}, restarting`);
      this.d.restart();
    } catch (err) {
      const reason = err instanceof UpdateError ? err.message : 'update failed';
      await this.record({ kind: 'update', trigger, ok: false, from: this.d.version, to: rel.tag, rolledBack: false, error: reason });
      throw err;
    } finally {
      this.busy = false;
    }
  }

  private async switchTo(target: string): Promise<void> {
    const link = join(this.d.root, 'current');
    const tmp = `${link}.new`;
    await rm(tmp, { force: true });
    await symlink(target, tmp);
    await rename(tmp, link); // atomic
  }

  private async record(entry: Parameters<HistoryStore['add']>[0]): Promise<void> {
    try { await this.d.history.add(entry); } catch { /* the history must not decide what runs */ }
  }

  /**
   * Call once at startup. deploy/guard.mjs has already counted this start and rolled back when the
   * new version kept failing; here we record that, or record success after HEALTHY_MS.
   * Returns true when this version is not the one `current` should point to and a restart was asked.
   */
  async onStartup(): Promise<boolean> {
    const rb = await readFile(rolledBackFile(this.d.root), 'utf8').then((s) => JSON.parse(s) as Pick<Pending, 'from' | 'to' | 'trigger'>, () => undefined);
    if (rb) {
      await rm(rolledBackFile(this.d.root), { force: true });
      await this.record({ kind: 'update', trigger: rb.trigger, ok: false, from: rb.from, to: rb.to, rolledBack: true, error: 'The new version did not stay up, so the previous one was put back.' });
    }
    let p: Pending;
    try { p = JSON.parse(await readFile(marker(this.d.root), 'utf8')) as Pending; } catch { return false; }
    const here = await readlink(join(this.d.root, 'current')).catch(() => '');
    if (p.to !== `v${this.d.version}`) {
      if (here === p.toDir) {
        // current points at a release that says it is another version: put the old one back.
        await this.switchTo(p.fromDir);
        await rm(marker(this.d.root), { force: true });
        await this.record({ kind: 'update', trigger: p.trigger, ok: false, from: p.from, to: p.to, rolledBack: true, error: 'The new version reported a different version number, so the previous one was put back.' });
        this.d.restart();
        return true;
      }
      await rm(marker(this.d.root), { force: true });
      return false;
    }
    (this.d.setTimer ?? ((fn, ms) => setTimeout(fn, ms).unref()))(() => {
      void (async () => {
        // Only the update this timer belongs to may be closed.
        const now = await readFile(marker(this.d.root), 'utf8').then((s) => JSON.parse(s) as Pending, () => undefined);
        if (now?.id !== p.id) return;
        await rm(marker(this.d.root), { force: true });
        await this.record({ kind: 'update', trigger: p.trigger, ok: true, from: p.from, to: p.to, rolledBack: false });
      })();
    }, HEALTHY_MS);
    return false;
  }
}

/** True when `current` is a symlink, i.e. this install can be updated. */
export async function canUpdate(root: string): Promise<boolean> {
  return (await lstat(join(root, 'current')).catch(() => undefined))?.isSymbolicLink() ?? false;
}
