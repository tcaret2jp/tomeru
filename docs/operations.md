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
