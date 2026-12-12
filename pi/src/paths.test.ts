import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { configDir, stateDir } from './paths.js';

describe('paths', () => {
  it('defaults under the home directory', () => {
    expect(configDir({})).toBe(join(homedir(), '.config', 'marginalia'));
    expect(stateDir({})).toBe(join(homedir(), '.local', 'state', 'marginalia'));
  });

  it('follows absolute XDG directories', () => {
    expect(configDir({ XDG_CONFIG_HOME: '/x/cfg' })).toBe('/x/cfg/marginalia');
    expect(stateDir({ XDG_STATE_HOME: '/x/st' })).toBe('/x/st/marginalia');
  });

  it('ignores empty and relative XDG values', () => {
    expect(configDir({ XDG_CONFIG_HOME: '' })).toBe(join(homedir(), '.config', 'marginalia'));
    expect(configDir({ XDG_CONFIG_HOME: 'rel' })).toBe(join(homedir(), '.config', 'marginalia'));
    expect(stateDir({ XDG_STATE_HOME: 'rel' })).toBe(join(homedir(), '.local', 'state', 'marginalia'));
  });

  it('uses an absolute Marginalia override as is', () => {
    expect(configDir({ MARGINALIA_CONFIG_DIR: '/tmp/c' })).toBe('/tmp/c');
    expect(stateDir({ MARGINALIA_STATE_DIR: '/tmp/s' })).toBe('/tmp/s');
  });

  it('treats an empty override as unset and rejects a relative one', () => {
    expect(configDir({ MARGINALIA_CONFIG_DIR: '' })).toBe(join(homedir(), '.config', 'marginalia'));
    expect(() => configDir({ MARGINALIA_CONFIG_DIR: 'here' })).toThrow(/absolute/);
    expect(() => stateDir({ MARGINALIA_STATE_DIR: '../s' })).toThrow(/absolute/);
  });
});
