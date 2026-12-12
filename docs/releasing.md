# Releasing

Nothing is published until you push a version tag.

1. Set the same new version (`X.Y.Z`) in `package.json`, `pi/package.json`, `shared/package.json` and `web-app/package.json`; commit and push to `main`.
2. Push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The **Release** workflow runs the tests, builds `marginalia-vX.Y.Z.tar.gz` and its `.sha256`, creates the GitHub Release, attaches both, and moves the `release` branch to the tag.
4. The Pi finds the Release within 6 hours (or press the update button on the status page) and installs it. See [operations.md](operations.md).
5. Vercel deploys the web app from the `release` branch only. In the Vercel project: Production Branch = `release`, and turn off deployments for `main` (Settings → Git → "Ignored Build Step" with `exit 0` for other branches, or disable Preview deployments).

`scripts/package-release.sh vX.Y.Z` builds the same files on your machine. Before each Release, run the checks in [security-check.md](security-check.md).
