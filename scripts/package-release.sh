#!/usr/bin/env bash
# Builds marginalia-<tag>.tar.gz and its .sha256 in ./release-out. Usage: scripts/package-release.sh vX.Y.Z
set -euo pipefail
tag="${1:?usage: package-release.sh vX.Y.Z}"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "tag must look like v1.2.3" >&2; exit 1; }
ver="${tag#v}"
for f in package.json pi/package.json web-app/package.json; do
  [[ "$(node -p "require('./$f').version")" == "$ver" ]] || { echo "$f version is not $ver" >&2; exit 1; }
done
npm ci
npx tsc -b shared pi
out="$PWD/release-out"; stage="$(mktemp -d)"
rm -rf "$out"; mkdir -p "$out" "$stage/pi" "$stage/shared"
cp package.json package-lock.json "$stage/"
cp pi/package.json "$stage/pi/"; cp -r pi/dist "$stage/pi/dist"
cp shared/package.json "$stage/shared/"; [ -d shared/dist ] && cp -r shared/dist "$stage/shared/dist"
# Only the Pi and shared packages: production dependencies of those two.
node -e "
const fs=require('fs');const f=process.argv[1]+'/package.json';const p=JSON.parse(fs.readFileSync(f));
p.workspaces=['shared','pi'];delete p.devDependencies;fs.writeFileSync(f,JSON.stringify(p,null,2));" "$stage"
(cd "$stage" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --package-lock-only=false >/dev/null)
find "$stage/pi" "$stage/shared" -name '*.map' -delete
tar -czf "$out/marginalia-$tag.tar.gz" -C "$stage" .
(cd "$out" && sha256sum "marginalia-$tag.tar.gz" > "marginalia-$tag.tar.gz.sha256")
rm -rf "$stage"
ls -l "$out"
