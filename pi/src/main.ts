import { ConfigError, loadConfig, readSecret } from './config.js';
import { configDir, stateDir } from './paths.js';
import { startService } from './service.js';
import { VERSION } from './version.js';
import { homedir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  if (process.argv.includes('--version')) {
    console.log(`marginalia ${VERSION}`);
    return;
  }
  const config = await loadConfig();
  const notionToken = await readSecret('notion-token');
  if (config.allowedLogins.length === 0) {
    console.error(`marginalia: "allowedLogins" is empty in ${configDir()}/config.json, so every request will be refused.`);
  }
  const service = await startService({ config, notionToken, stateDir: stateDir(), appRoot: process.env.MARGINALIA_APP_ROOT ?? join(homedir(), '.local', 'share', 'marginalia') });
  console.log(`marginalia ${VERSION} listening on 127.0.0.1:${service.port}`);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`marginalia: ${signal}, stopping`);
    service.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  // Configuration problems are written for the owner; anything else gets only its name.
  if (err instanceof ConfigError) console.error(`marginalia: ${err.message}`);
  else console.error(`marginalia: could not start (${err instanceof Error ? err.name : 'error'})`);
  process.exit(1);
});
