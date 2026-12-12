# Releasing

Nothing is published until you publish a Release on GitHub.

1. Set the same new version (`X.Y.Z`) in `package.json`, `pi/package.json`, `shared/package.json` and `web-app/package.json`; commit and push to `main`.
2. On GitHub, create a Release with the tag `vX.Y.Z` (not a draft or pre-release) on that commit.
3. The **Release** workflow runs the tests, builds `marginalia-vX.Y.Z.tar.gz` and its `.sha256`, attaches both to the Release, and moves the `release` branch to the tag.
4. The Pi finds the Release within 6 hours (or press the update button on the status page) and installs it. See [operations.md](operations.md).
5. Vercel deploys the web app from the `release` branch only. In the Vercel project: Production Branch = `release`, and turn off deployments for `main` (Settings → Git → "Ignored Build Step" with `exit 0` for other branches, or disable Preview deployments).

`scripts/package-release.sh vX.Y.Z` builds the same files on your machine. Before each Release, run the checks in [security-check.md](security-check.md).
