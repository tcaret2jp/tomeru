import { loadConfig } from './config.js';
import { loginInBrowser, playwrightLauncher, profileDirIn } from './kindle/session.js';
import { stateDir } from './paths.js';

/** `npm run login`: sign in to Amazon once, on the Pi's own screen. */
async function main(): Promise<void> {
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    console.error('tomeru login: no screen found. Run this in a terminal on the Pi desktop (or over VNC).');
    process.exit(1);
  }
  const config = await loadConfig();
  const launch = playwrightLauncher(profileDirIn(stateDir()), config.chromiumPath);
  console.log('A browser window opens. Sign in to Amazon there; the window closes by itself.');
  let result;
  try {
    result = await loginInBrowser(launch);
  } catch (err) {
    console.error(`tomeru login: could not open the browser (${err instanceof Error ? err.name : 'error'}).`);
    console.error('If the service is checking the session right now, wait a minute and run it again.');
    process.exit(1);
  }
  if (result === 'timeout') {
    console.error('tomeru login: not signed in within 10 minutes. Run it again.');
    process.exit(1);
  }
  console.log(result === 'already' ? 'Already signed in. Nothing to do.' : 'Signed in. The session is saved on this Pi.');
}

main().catch((err: unknown) => {
  // Only the error's name: its message can hold page text or paths.
  console.error(`tomeru login: failed (${err instanceof Error ? err.name : 'error'})`);
  process.exit(1);
});
