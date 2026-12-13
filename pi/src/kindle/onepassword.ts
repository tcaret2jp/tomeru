import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readSecret } from '../config.js';

/** What Amazon's sign-in form asks for. `otp` is a fresh one-time code, when the item has one. */
export interface AmazonCredentials {
  username: string;
  password: string;
  otp?: () => Promise<string | undefined>;
}

export type RunOp = (args: string[], env: NodeJS.ProcessEnv) => Promise<string>;

const runOp: RunOp = (args, env) =>
  new Promise((resolve, reject) => {
    // Only the op binary's stdout is kept; its stderr can name items, so it is dropped.
    execFile('op', args, { env, timeout: 20_000, maxBuffer: 64 * 1024 }, (err, stdout) => (err ? reject(new Error('op failed')) : resolve(stdout)));
  });

/** Folder of the 1Password service account token, a file only the owner can read. */
export function opConfigDir(): string {
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'op');
}

/**
 * Reads the Amazon login from 1Password with a service account. Nothing read here is
 * logged or stored by Tomeru; it goes from `op` into the sign-in form and no further.
 */
export async function readAmazonCredentials(
  where: { vault: string; item: string },
  run: RunOp = runOp,
  tokenDir = opConfigDir(),
): Promise<AmazonCredentials> {
  const token = await readSecret('service-account-token', tokenDir);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, OP_SERVICE_ACCOUNT_TOKEN: token };
  const read = async (field: string) => (await run(['read', '--no-newline', `op://${where.vault}/${where.item}/${field}`], env)).trim();
  const [username, password] = await Promise.all([read('username'), read('password')]);
  if (!username || !password) throw new Error('empty login');
  // The code is read only when Amazon asks for it, so it is as fresh as possible.
  const otp = async () =>
    (await run(['item', 'get', where.item, '--vault', where.vault, '--otp'], env).then((v) => v.trim(), () => '')) || undefined;
  return { username, password, otp };
}
