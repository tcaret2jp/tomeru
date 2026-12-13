import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { configDir } from './paths.js';
import { readJsonIfExists } from './fsutil.js';

/** Hand-edited, per-machine values. Lives in config.json in the config dir. */
export interface Config {
  /** Port the API listens on, on 127.0.0.1 only. tailscale serve proxies to it. */
  port: number;
  /** Tailscale logins (Tailscale-User-Login) allowed to use the API. */
  allowedLogins: string[];
  /** Web app origins allowed by CORS, e.g. the Vercel URL. */
  allowedOrigins: string[];
  /** Chromium used for reading Kindle. */
  chromiumPath: string;
  /** Where the Amazon login lives in 1Password. Absent: no automatic sign-in, use `npm run login`. */
  onePassword?: { vault: string; item: string };
}

export const DEFAULT_CONFIG: Config = {
  port: 8787,
  allowedLogins: [],
  allowedOrigins: [],
  chromiumPath: '/usr/bin/chromium',
};

export class ConfigError extends Error {
  override name = 'ConfigError';
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && v.length > 0)) {
    throw new ConfigError(`config.json: "${field}" must be an array of non-empty strings`);
  }
  return value;
}

/** Validate a parsed config.json, filling in defaults for missing fields. */
export function parseConfig(raw: unknown): Config {
  if (raw === undefined) return { ...DEFAULT_CONFIG };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ConfigError('config.json must be a JSON object');
  }
  const r = raw as Record<string, unknown>;
  const known = new Set([...Object.keys(DEFAULT_CONFIG), 'onePassword']);
  const unknown = Object.keys(r).filter((k) => !known.has(k));
  if (unknown.length > 0) throw new ConfigError(`config.json: unknown field(s): ${unknown.join(', ')}`);

  const config = { ...DEFAULT_CONFIG };
  if (r.port !== undefined) {
    if (typeof r.port !== 'number' || !Number.isInteger(r.port) || r.port < 1 || r.port > 65535) {
      throw new ConfigError('config.json: "port" must be an integer from 1 to 65535');
    }
    config.port = r.port;
  }
  if (r.allowedLogins !== undefined) config.allowedLogins = stringArray(r.allowedLogins, 'allowedLogins');
  if (r.allowedOrigins !== undefined) {
    config.allowedOrigins = stringArray(r.allowedOrigins, 'allowedOrigins');
    for (const o of config.allowedOrigins) {
      let url: URL;
      try {
        url = new URL(o);
      } catch {
        throw new ConfigError('config.json: an entry in "allowedOrigins" is not a URL');
      }
      if (url.origin !== o) {
        throw new ConfigError('config.json: "allowedOrigins" entries must be bare origins like https://example.app');
      }
    }
  }
  if (r.chromiumPath !== undefined) {
    if (typeof r.chromiumPath !== 'string' || r.chromiumPath === '') {
      throw new ConfigError('config.json: "chromiumPath" must be a non-empty string');
    }
    config.chromiumPath = r.chromiumPath;
  }
  if (r.onePassword !== undefined) {
    const o = r.onePassword as Record<string, unknown> | null;
    if (typeof o !== 'object' || o === null || Array.isArray(o) || typeof o.vault !== 'string' || o.vault === '' || typeof o.item !== 'string' || o.item === '' || Object.keys(o).some((k) => k !== 'vault' && k !== 'item')) {
      throw new ConfigError('config.json: "onePassword" must be {"vault": "...", "item": "..."}');
    }
    config.onePassword = { vault: o.vault, item: o.item };
  }
  return config;
}

export async function loadConfig(dir = configDir()): Promise<Config> {
  return parseConfig(await readJsonIfExists(join(dir, 'config.json')));
}

/**
 * Read a secret file from the config dir. It must be a regular file (not a
 * symlink) that group and others cannot read. The file is opened once and
 * checked through the same handle, so it cannot be swapped in between.
 */
export async function readSecret(name: string, dir = configDir()): Promise<string> {
  const path = join(dir, name);
  let fh;
  try {
    fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new ConfigError(`Secret "${name}" is missing. Put it at ${path} with chmod 600.`);
    if (code === 'ELOOP') throw new ConfigError(`Secret "${name}" must not be a symlink: ${path}`);
    throw err;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new ConfigError(`Secret "${name}" must be a regular file: ${path}`);
    if ((st.mode & 0o077) !== 0) {
      throw new ConfigError(`Secret "${name}" is readable by others. Run: chmod 600 ${path}`);
    }
    const value = (await fh.readFile('utf8')).trim();
    if (value === '') throw new ConfigError(`Secret "${name}" is empty: ${path}`);
    return value;
  } finally {
    await fh.close();
  }
}
