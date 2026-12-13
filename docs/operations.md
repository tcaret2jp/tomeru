# Running Tomeru on the Pi

The service runs as a systemd **user** unit, so it needs no root and keeps the owner's files private.

## Install

```bash
sudo loginctl enable-linger "$USER"        # keep user services running without a login
mkdir -p ~/.local/share/tomeru ~/.config/systemd/user ~/.local/state/tomeru
```

Put the built app in `~/.local/share/tomeru/current` (it holds `pi/dist`, `shared/dist` and `node_modules`), write `~/.config/tomeru/config.json` and `notion-token` as in [configuration.md](configuration.md), then:

```bash
cp deploy/tomeru.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now tomeru
```

## Sign in to Amazon (once)

Tomeru reads Kindle with the cookies of a browser you signed in yourself. Tomeru never stores your Amazon password; it keeps only the cookies. On the Pi's own screen (desktop or VNC), in a terminal:

```bash
cd ~/.local/share/tomeru/current && node pi/dist/login.js
```

A Chromium window opens on Amazon's sign-in page. Sign in there (2-step verification included); the window closes by itself once the notebook page loads. The cookies stay in `~/.local/state/tomeru/amazon-profile` (mode 700).

The service checks the session 20 seconds after it starts and every 6 hours (every 10 minutes while it is gone, so signing in again is noticed without a restart), and the web app shows "ログイン中" or "切れています". When it says "切れています", run the command above again. A check that fails for another reason (no network, no Chromium) leaves the state as it was.

### Signing in again by itself (1Password)

When `onePassword` is set in `config.json`, a lost session is not left for you to fix: the service reads the Amazon login from 1Password with a service account and fills Amazon's sign-in form in the headless browser. It tries at most once every 10 minutes (remembered across restarts), which limits the risk of a wrong login locking the account, and it falls back to "切れています" when it fails.

1. Save the service account token (read-only, on the vault that holds the login): `umask 077; cat > ~/.config/op/service-account-token`, then Ctrl-D.
2. In `config.json` add `"onePassword": {"vault": "<vault ID>", "item": "Amazon"}`. Use the vault **ID** (`op vault list`): a secret reference cannot contain non-ASCII names.
3. The item needs `username` and `password`. If Amazon asks for 2-step verification, the item also needs a one-time password field (any label; read with `op item get --otp`); without it, sign in once with the command above and tick "Don't require OTP on this browser" so the cookies carry it.

While `op` runs, the service account token is in that process's environment, readable by the same Unix user. The login goes from `op` into the form fields only. It is never logged or written to disk by Tomeru.

Anyone who can read that folder can act as you on Amazon, so treat it like a password file: do not back it up to cloud storage, and delete the folder to sign out.

## What an import reads

An import opens `read.amazon.co.jp/notebook` headless with the saved session, lists your books, and reads each book's highlights page by page, with a pause between books. Highlights keep Amazon's own ID, so a re-import updates rows instead of duplicating them.

Safety rules the reader follows:

- A book counts as "read to the end" (so missing highlights may be marked Archived? in Notion) only when it paged out cleanly, had at least one highlight, and Amazon did not say some were left out for export limits. An empty result is never treated as "everything was deleted".
- If a highlight cannot be given an ID, or the page looks different from what Tomeru expects, the import stops and writes nothing.
- A signed-out session stops the import with "Signed out of Amazon" and the web app shows "切れています".

A check and an import never open Chromium at the same time; they take turns.

## Look at it

```bash
systemctl --user status tomeru
journalctl --user -u tomeru -n 50
```

The log has no highlight text, page text or tokens, only short messages and error names.

## Share it on the tailnet

The service listens on `127.0.0.1:<port>` only. Publish it to your tailnet (never with Funnel):

```bash
sudo tailscale set --operator="$USER"      # once, so serve does not need sudo
tailscale serve --bg --https=443 http://127.0.0.1:8787
```

HTTPS must be enabled for the tailnet (admin console, DNS, HTTPS Certificates).

Use the port from `config.json`. `tailscale serve status` shows what is published.

## Restart and stop

`systemctl --user restart tomeru`. A running import is asked to stop first (up to 10 seconds), and the next start carries on from the saved settings and history. If the service crashes, systemd starts it again after 5 seconds; after 10 starts in 5 minutes systemd gives up and leaves it failed. Then run `systemctl --user reset-failed tomeru` and `systemctl --user start tomeru`.

## Updates

The service checks GitHub Releases 30 seconds after it starts and every 6 hours. When a newer plain tag (`vX.Y.Z`, not a pre-release) has the assets `tomeru-vX.Y.Z.tar.gz` and `tomeru-vX.Y.Z.tar.gz.sha256`, it waits for a running import to finish, checks the SHA-256, unpacks into `~/.local/share/tomeru/releases/vX.Y.Z`, switches the `current` symlink and restarts. The tarball holds `pi/dist`, `shared/dist`, `package.json`, `pi/package.json` and `node_modules` (production only), at its top level.

If the new version cannot stay up (`deploy/guard.mjs` counts its starts before it runs; copy it to `~/.local/share/tomeru/guard.mjs`, outside the releases; more than 3 starts, or running less than 60 seconds each, means going back), the service puts the previous version back and records it in the history. Updates only work when `current` is a symlink. Set `TOMERU_APP_ROOT` to move the folder.

The checksum guards against a damaged download, not a hijacked release: only the repository owner can publish releases, so keep the GitHub account protected with 2-step verification.

## When something goes wrong

| Sign | What to do |
|---|---|
| The status page says "Pi につながりません" | Is the phone/Mac on the tailnet? On the Pi: `systemctl --user status tomeru`, then `tailscale serve status`. Restart with `systemctl --user restart tomeru`. |
| "本人を確かめられませんでした" | The Tailscale login of that device is not in `allowedLogins` in `~/.config/tomeru/config.json`. Fix it and restart. |
| Imports fail with "The Notion databases are not set yet" | Open Settings in the web app and enter the two data source IDs. |
| Notion says unauthorized | The token was revoked or the integration lost access to the databases. Make a new token, write it to `~/.config/tomeru/notion-token` (`chmod 600`), then restart. Share DB_Books and DB_Highlights with the integration again if needed. |
| A bad update | It goes back by itself after 3 failed starts. By hand: `ln -sfn <old releases/vX.Y.Z folder> ~/.local/share/tomeru/current && systemctl --user restart tomeru`, and remove `update-pending.json` next to it. |
| The Pi was off for a while | Nothing to do. The next import runs at once when the last one is older than the interval (not at night, 2:00–7:00). |
| Highlights look wrong in Notion | Kindle rows are matched by Highlight ID and never delete anything: a missing highlight is only marked Archived?. Rows you added by hand have no Highlight ID and are never changed by imports. Clear Archived? to bring one back. |
| Suspect the token leaked | Revoke it in Notion (Settings → Connections), make a new one, replace the file, restart. Run [security-check.md](security-check.md). |

Backups: the only state on the Pi is `~/.config/tomeru` (config and token) and `~/.local/state/tomeru` (settings and 90 days of history). Notion holds all the highlights. Losing the state only loses the history and settings.
