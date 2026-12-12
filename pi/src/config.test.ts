import { chmod, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_CONFIG, loadConfig, parseConfig, readSecret } from './config.js';

describe('parseConfig', () => {
  it('uses defaults when config.json is missing', () => {
    expect(parseConfig(undefined)).toEqual(DEFAULT_CONFIG);
  });

  it('accepts a full config', () => {
    const c = parseConfig({
      port: 9000,
      allowedLogins: ['me@github'],
      allowedOrigins: ['https://marginalia.example.app'],
      chromiumPath: '/opt/chromium',
    });
    expect(c.port).toBe(9000);
    expect(c.allowedOrigins).toEqual(['https://marginalia.example.app']);
  });

  it.each([
    [{ port: 0 }, /port/],
    [{ port: '8787' }, /port/],
    [{ allowedLogins: 'me' }, /allowedLogins/],
    [{ allowedOrigins: ['https://x.app/'] }, /bare origin/],
    [{ allowedOrigins: ['nope'] }, /not a URL/],
    [{ typo: 1 }, /unknown field/],
    [[], /JSON object/],
  ])('rejects %j', (raw, message) => {
    expect(() => parseConfig(raw)).toThrow(message);
  });
});

describe('loadConfig / readSecret', () => {
  async function dir(): Promise<string> {
    return mkdtemp(join(tmpdir(), 'marginalia-config-'));
  }

  it('reports invalid JSON with the file path', async () => {
    const d = await dir();
    await writeFile(join(d, 'config.json'), '{');
    await expect(loadConfig(d)).rejects.toThrow(/config\.json is not valid JSON/);
  });

  it('reads a private secret and trims it', async () => {
    const d = await dir();
    await writeFile(join(d, 'notion-token'), 'secret-value\n', { mode: 0o600 });
    await expect(readSecret('notion-token', d)).resolves.toBe('secret-value');
  });

  it('refuses a secret readable by others', async () => {
    const d = await dir();
    const p = join(d, 'notion-token');
    await writeFile(p, 'secret-value');
    await chmod(p, 0o644);
    await expect(readSecret('notion-token', d)).rejects.toThrow(ConfigError);
    await expect(readSecret('notion-token', d)).rejects.toThrow(/chmod 600/);
  });

  it('explains where a missing secret goes', async () => {
    const d = await dir();
    await expect(readSecret('notion-token', d)).rejects.toThrow(/Put it at .*notion-token/);
  });

  it('never includes the secret value in errors', async () => {
    const d = await dir();
    const p = join(d, 'notion-token');
    await writeFile(p, 'super-secret-xyz');
    await chmod(p, 0o640);
    await expect(readSecret('notion-token', d)).rejects.not.toThrow(/super-secret-xyz/);
  });

  it('refuses a symlink and a directory', async () => {
    const d = await dir();
    await writeFile(join(d, 'real'), 'x', { mode: 0o600 });
    await symlink(join(d, 'real'), join(d, 'notion-token'));
    await expect(readSecret('notion-token', d)).rejects.toThrow(/symlink/);
    await mkdtemp(join(d, 'sub-'));
    await expect(readSecret('.', d)).rejects.toThrow(/regular file|secret/i);
  });

  it('does not echo pasted credentials from config.json', async () => {
    expect(() => parseConfig({ allowedOrigins: ['https://user:hunter2@x.app/path'] })).toThrow(/bare origins/);
    try {
      parseConfig({ allowedOrigins: ['hunter2'] });
    } catch (err) {
      expect((err as Error).message).not.toContain('hunter2');
    }
    const d = await dir();
    await writeFile(join(d, 'config.json'), '{"token": hunter2');
    await expect(loadConfig(d)).rejects.not.toThrow(/hunter2/);
  });
});
