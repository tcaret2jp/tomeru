import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readAmazonCredentials } from './onepassword.js';

describe('readAmazonCredentials', () => {
  it('reads username and password with the service account token, and the code only on demand', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'op-'));
    await writeFile(join(dir, 'service-account-token'), 'ops_token\n');
    await chmod(join(dir, 'service-account-token'), 0o600);
    const calls: { args: string[]; token?: string }[] = [];
    const run = async (args: string[], env: NodeJS.ProcessEnv) => {
      calls.push({ args, token: env.OP_SERVICE_ACCOUNT_TOKEN });
      if (args[0] === 'item') return '123456\n';
      return args[2].endsWith('/username') ? 'me@example.test\n' : args[2].endsWith('/password') ? 'secret' : '123456';
    };
    const c = await readAmazonCredentials({ vault: 'V', item: 'Amazon' }, run, dir);
    expect(c).toMatchObject({ username: 'me@example.test', password: 'secret' });
    expect(calls).toHaveLength(2);
    expect(calls.every((x) => x.token === 'ops_token')).toBe(true);
    expect(await c.otp?.()).toBe('123456');
    expect(calls).toHaveLength(3);
  });
  it('refuses a token file others can read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'op-'));
    await writeFile(join(dir, 'service-account-token'), 't');
    await chmod(join(dir, 'service-account-token'), 0o644);
    await expect(readAmazonCredentials({ vault: 'V', item: 'A' }, async () => '', dir)).rejects.toThrow();
  });
});
