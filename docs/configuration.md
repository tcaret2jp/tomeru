# Configuration on the Pi

Nothing in this file is a real value. Real values live only on the Pi, outside the repository.

## Where things live

| What | Path | Who writes it | Mode |
| --- | --- | --- | --- |
| Config (`config.json`) | `~/.config/tomeru/config.json` | You, by hand | 600 |
| Notion integration token | `~/.config/tomeru/notion-token` | You, by hand | **600 (required)** |
| Settings (`settings.json`) | `~/.local/state/tomeru/settings.json` | The web app, through the API | 600 |
| Import history | `~/.local/state/tomeru/` | The service | 600 |
| Amazon browser profile (cookies) | `~/.local/state/tomeru/` | The service | 700 |

The directories follow `XDG_CONFIG_HOME` / `XDG_STATE_HOME`. For tests or a second instance, override them with `TOMERU_CONFIG_DIR` and `TOMERU_STATE_DIR`.

Secret files must be regular files (not symlinks) that only you can read. Reading one fails with the `chmod` to run otherwise. Error messages never contain the secret or the contents of `config.json`.

The service is the only writer of `settings.json`; do not run two instances against the same state directory.

## config.json

All fields are optional. Unknown fields are an error, so typos do not pass silently.

```json
{
  "port": 8787,
  "allowedLogins": ["you@github"],
  "allowedOrigins": ["https://your-app.vercel.app"],
  "chromiumPath": "/usr/bin/chromium",
  "onePassword": { "vault": "<vault ID>", "item": "Amazon" }
}
```

- `port` — the API listens on `127.0.0.1:<port>` only. `tailscale serve` forwards the tailnet to it.
- `allowedLogins` — Tailscale logins (`Tailscale-User-Login`) allowed to use the API. Empty means nobody.
- `allowedOrigins` — web app origins allowed by CORS. A bare origin, no path or trailing slash.
- `chromiumPath` — the Chromium used to read Kindle.
- `onePassword` — where the Amazon login lives in 1Password (vault ID and item). Optional; enables signing in again by itself. The service account token goes in `~/.config/op/service-account-token` (mode 600). See `operations.md`.

## Notion token

1. Create an internal integration in Notion and copy its token.
2. Save it on the Pi:

```bash
install -d -m 700 ~/.config/tomeru
install -m 600 /dev/stdin ~/.config/tomeru/notion-token   # paste, then Ctrl-D
```

3. In Notion, share the Books and Highlights databases with the integration.

## Settings changed from the web app

`settings.json` holds the import frequency (`hourly`, `every6h`, `daily`, `off`) and the Notion data source IDs for books and highlights. Change them from the web app's settings page rather than by hand.

## Who can call the API

The API listens on `127.0.0.1` only and trusts the `Tailscale-User-Login` header that `tailscale serve` adds. Anyone who reaches the API through your tailnet is identified by Tailscale, and a request from the web app also has to come from an origin in `allowedOrigins`.

Limit: another process running as a user on the Pi itself can connect to `127.0.0.1` and set that header. This is accepted for a single-user Pi. Do not run other people's code on it, and do not expose the port with anything but `tailscale serve` (never Funnel).
