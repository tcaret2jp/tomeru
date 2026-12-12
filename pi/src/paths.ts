import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

type Env = Record<string, string | undefined>;

/** An unset or empty variable counts as not set. */
function value(env: Env, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v === '' ? undefined : v;
}

/** XDG says relative paths must be ignored. */
function xdg(env: Env, name: string, fallback: string): string {
  const v = value(env, name);
  return v !== undefined && isAbsolute(v) ? v : fallback;
}

function override(env: Env, name: string): string | undefined {
  const v = value(env, name);
  if (v !== undefined && !isAbsolute(v)) throw new Error(`${name} must be an absolute path`);
  return v;
}

/** Hand-edited config and secrets. Never inside the repository. */
export function configDir(env: Env = process.env): string {
  return override(env, 'MARGINALIA_CONFIG_DIR') ?? join(xdg(env, 'XDG_CONFIG_HOME', join(homedir(), '.config')), 'marginalia');
}

/** Data the service writes: settings changed from the web app, history, browser profile. */
export function stateDir(env: Env = process.env): string {
  return override(env, 'MARGINALIA_STATE_DIR') ?? join(xdg(env, 'XDG_STATE_HOME', join(homedir(), '.local', 'state')), 'marginalia');
}
