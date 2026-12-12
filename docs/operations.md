# Running Marginalia on the Pi

The service runs as a systemd **user** unit, so it needs no root and keeps the owner's files private.

## Install

```bash
sudo loginctl enable-linger "$USER"        # keep user services running without a login
mkdir -p ~/.local/share/marginalia ~/.config/systemd/user ~/.local/state/marginalia
```

Put the built app in `~/.local/share/marginalia/current` (it holds `pi/dist`, `shared/dist` and `node_modules`), write `~/.config/marginalia/config.json` and `notion-token` as in [configuration.md](configuration.md), then:

```bash
cp deploy/marginalia.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now marginalia
```

## Look at it

```bash
systemctl --user status marginalia
journalctl --user -u marginalia -n 50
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

`systemctl --user restart marginalia`. A running import is asked to stop first (up to 10 seconds), and the next start carries on from the saved settings and history. If the service crashes, systemd starts it again after 5 seconds; after 10 starts in 5 minutes systemd gives up and leaves it failed. Then run `systemctl --user reset-failed marginalia` and `systemctl --user start marginalia`.

## Updates

The service checks GitHub Releases 30 seconds after it starts and every 6 hours. When a newer plain tag (`vX.Y.Z`, not a pre-release) has the assets `marginalia-vX.Y.Z.tar.gz` and `marginalia-vX.Y.Z.tar.gz.sha256`, it waits for a running import to finish, checks the SHA-256, unpacks into `~/.local/share/marginalia/releases/vX.Y.Z`, switches the `current` symlink and restarts. The tarball holds `pi/dist`, `shared/dist`, `package.json`, `pi/package.json` and `node_modules` (production only), at its top level.

If the new version cannot stay up (`deploy/guard.mjs` counts its starts before it runs; copy it to `~/.local/share/marginalia/guard.mjs`, outside the releases; more than 3 starts, or running less than 60 seconds each, means going back), the service puts the previous version back and records it in the history. Updates only work when `current` is a symlink. Set `MARGINALIA_APP_ROOT` to move the folder.

The checksum guards against a damaged download, not a hijacked release: only the repository owner can publish releases, so keep the GitHub account protected with 2-step verification.

## When something goes wrong

| Sign | What to do |
|---|---|
| The status page says "Pi につながりません" | Is the phone/Mac on the tailnet? On the Pi: `systemctl --user status marginalia`, then `tailscale serve status`. Restart with `systemctl --user restart marginalia`. |
| "本人を確かめられませんでした" | The Tailscale login of that device is not in `allowedLogins` in `~/.config/marginalia/config.json`. Fix it and restart. |
| Imports fail with "The Notion databases are not set yet" | Open Settings in the web app and enter the two data source IDs. |
| Notion says unauthorized | The token was revoked or the integration lost access to the databases. Make a new token, write it to `~/.config/marginalia/notion-token` (`chmod 600`), then restart. Share DB_Books and DB_Highlights with the integration again if needed. |
| A bad update | It goes back by itself after 3 failed starts. By hand: `ln -sfn <old releases/vX.Y.Z folder> ~/.local/share/marginalia/current && systemctl --user restart marginalia`, and remove `update-pending.json` next to it. |
| The Pi was off for a while | Nothing to do. The next import runs at once when the last one is older than the interval (not at night, 2:00–7:00). |
| Highlights look wrong in Notion | Kindle rows are matched by Highlight ID and never delete anything: a missing highlight is only marked Archived?. Rows you added by hand have no Highlight ID and are never changed by imports. Clear Archived? to bring one back. |
| Suspect the token leaked | Revoke it in Notion (Settings → Connections), make a new one, replace the file, restart. Run [security-check.md](security-check.md). |

Backups: the only state on the Pi is `~/.config/marginalia` (config and token) and `~/.local/state/marginalia` (settings and 90 days of history). Notion holds all the highlights. Losing the state only loses the history and settings.
