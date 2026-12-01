#!/bin/sh
# Publish dist/ to the gh-pages branch (GitHub Pages serves it at showdown.jaydenlin.net).
# Run node site/build.mjs first. The branch holds only the built site; each deploy replaces it.
set -eu
cd "$(dirname "$0")/.."
[ -f dist/index.html ] || { echo "dist/ is missing: run node site/build.mjs" >&2; exit 1; }
REMOTE="$(git remote get-url origin)"
SRC="$(git rev-parse --short HEAD)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp -R dist/. "$TMP/"
echo "showdown.jaydenlin.net" > "$TMP/CNAME"
touch "$TMP/.nojekyll"
cd "$TMP"
git init -q -b gh-pages
git add -A
git -c user.name="$(git -C "$OLDPWD" config user.name)" -c user.email="$(git -C "$OLDPWD" config user.email)" \
  commit -q -m "Deploy site built from $SRC"
git push -q --force "$REMOTE" gh-pages
echo "deployed $SRC to gh-pages"
