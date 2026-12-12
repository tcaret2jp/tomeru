// Runs before every start (systemd ExecStartPre). It lives outside the releases, so a broken
// release cannot stop it. After an update it counts the starts of the new version and, when the
// new version keeps failing, puts the previous one back. Keep this file dependency-free.
import { readFileSync, writeFileSync, renameSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const MAX_STARTS = 3;
const root = process.env.MARGINALIA_APP_ROOT || join(homedir(), '.local', 'share', 'marginalia');
const markerPath = join(root, 'update-pending.json');
const writeAtomic = (path, text) => { writeFileSync(`${path}.tmp`, text, { mode: 0o600 }); renameSync(`${path}.tmp`, path); };

if (existsSync(markerPath)) {
  let p;
  try { p = JSON.parse(readFileSync(markerPath, 'utf8')); } catch { p = undefined; }
  if (p && typeof p.fromDir === 'string' && typeof p.id === 'string') {
    p.starts = (Number(p.starts) || 0) + 1;
    if (p.starts > MAX_STARTS) {
      const link = join(root, 'current');
      rmSync(`${link}.new`, { force: true });
      symlinkSync(p.fromDir, `${link}.new`);
      renameSync(`${link}.new`, link);
      writeAtomic(join(root, 'update-rolledback.json'), JSON.stringify({ from: p.from, to: p.to, trigger: p.trigger }));
      rmSync(markerPath, { force: true });
      console.error(`marginalia: ${p.to} did not stay up, went back to ${p.from}`);
    } else {
      writeAtomic(markerPath, JSON.stringify(p));
    }
  }
}
