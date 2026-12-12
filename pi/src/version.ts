import { readFileSync } from 'node:fs';

/** The running Marginalia version, read from pi/package.json. */
export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;
