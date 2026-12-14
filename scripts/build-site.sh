#!/usr/bin/env bash
# ==========================================================================
# Kandy's Treats — assemble the deployable site
# --------------------------------------------------------------------------
#   scripts/build-site.sh <production|preview> [out-dir]
#
# The site is static (no compile step), so "building" means copying an
# explicit ALLOWLIST of public files into out-dir. Anything not listed —
# supabase/, functions/, docs/, tests/, _to_delete/, .env*, .git, package
# files — can never reach the web server, even by accident.
#
# preview builds additionally:
#   • force the read-only guard on (window.KT_FORCE_PREVIEW, prepended to
#     js/core/kt.js) — independent of the hostname check;
#   • add <meta name="robots" content="noindex,nofollow"> to every page;
#   • ship a robots.txt that disallows everything.
# Both builds write version.json (commit, branch, build time) so anyone can
# see exactly what is deployed at /version.json.
#
# Server-owned files (.htaccess, .htpasswd, .well-known/, cgi-bin/, …) are
# never produced here; the deploy step also refuses to touch them.
# ==========================================================================
set -euo pipefail

TARGET="${1:-}"
OUT="${2:-dist}"
case "$TARGET" in
  production|preview) ;;
  *) echo "usage: $0 <production|preview> [out-dir]" >&2; exit 2 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUBLIC=(index.html manifest.webmanifest sw.js assets css js pages admin)

case "$OUT" in ""|"/"|"."|"$ROOT") echo "refusing to build into '$OUT'" >&2; exit 2 ;; esac
rm -rf "$OUT"
mkdir -p "$OUT"

for item in "${PUBLIC[@]}"; do
  [ -e "$ROOT/$item" ] || { echo "missing public item: $item" >&2; exit 1; }
  cp -R "$ROOT/$item" "$OUT/"
done

# OS litter and scratch files that live next to real assets.
find "$OUT" \( -name '.DS_Store' -o -name '*.probe' -o -name '*.bak' -o -name '.*.swp' \) -delete

# The commit actually checked out — NOT $GITHUB_SHA, which on a manual run is
# the commit of the branch the button was pressed on (main), not the one built.
COMMIT="$(git -C "$ROOT" rev-parse --verify -q HEAD || echo "${GITHUB_SHA:-unknown}")"
BRANCH="${DEPLOY_REF_NAME:-${GITHUB_REF_NAME:-$(git -C "$ROOT" symbolic-ref --short -q HEAD || echo unknown)}}"
printf '{"environment":"%s","commit":"%s","branch":"%s","builtAt":"%s"}\n' \
  "$TARGET" "$COMMIT" "$BRANCH" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$OUT/version.json"

# Give release-sensitive scripts new URLs so cached copies cannot mask a release.
for script in js/components/navbar js/admin/nav js/config/app js/utilities/service js/pages/utilities; do
  cp "$OUT/$script.js" "$OUT/$script.$COMMIT.js"
done
find "$OUT" -name '*.html' -print0 | xargs -0 env ASSET_REVISION="$COMMIT" perl -pi -e \
  's{(\bsrc=["\x27](?:\.\./)*(?:js/components/navbar|js/admin/nav|js/config/app|js/utilities/service|js/pages/utilities))\.js(?=["\x27])}{$1.$ENV{ASSET_REVISION}.js}g'

# The admin app too: every admin page script, every admin-* service module
# and the admin stylesheets get per-release names. The live host serves .js
# with a one-year Expires header, so without this a browser kept last week's
# admin-utilities.js next to this week's admin/utilities.js and sent the wrong
# arguments ("invalid input syntax for type integer" on Utilities → Overview).
# admin-* modules only import shared modules (supabase.js, …) whose names do
# not change, so there is still exactly one Supabase client.
for f in "$OUT"/js/admin/*.js "$OUT"/js/services/admin-*.js "$OUT"/css/admin*.css; do
  case "$f" in *."$COMMIT".*) continue ;; esac
  cp "$f" "${f%.*}.$COMMIT.${f##*.}"
done
find "$OUT" -name '*.html' -print0 | xargs -0 env ASSET_REVISION="$COMMIT" perl -pi -e \
  's{(\b(?:src|href)=["\x27](?:\.\./)*(?:js/admin/[a-z0-9-]+|css/admin[a-z0-9-]*))\.(js|css)(?=["\x27])}{$1.$ENV{ASSET_REVISION}.$2}g'
find "$OUT/js" -name '*.js' -print0 | xargs -0 env ASSET_REVISION="$COMMIT" perl -pi -e \
  's{((?:\.\./services/|\./)admin-[a-z-]+)\.js(?=["\x27])}{$1.$ENV{ASSET_REVISION}.js}g'

if [ "$TARGET" = "preview" ]; then
  KT="$OUT/js/core/kt.js"
  { printf 'window.KT_FORCE_PREVIEW = true; /* added by scripts/build-site.sh (preview) */\n'; cat "$KT"; } > "$KT.tmp"
  mv "$KT.tmp" "$KT"

  printf 'User-agent: *\nDisallow: /\n' > "$OUT/robots.txt"

  # perl -pi behaves the same on macOS and Linux (sed -i does not).
  # $d is reset at each file's end, so every page gets exactly one tag.
  find "$OUT" -name '*.html' -print0 | xargs -0 perl -pi -e \
    'if (!$d && s#<head>#<head>\n<meta name="robots" content="noindex,nofollow">#i) { $d = 1 } $d = 0 if eof'
fi

# Sanity checks — fail the build rather than ship something wrong.
[ -f "$OUT/index.html" ] || { echo "index.html missing" >&2; exit 1; }
for f in .env .git supabase functions _to_delete; do
  [ ! -e "$OUT/$f" ] || { echo "forbidden path in build: $f" >&2; exit 1; }
done
if [ "$TARGET" = "preview" ]; then
  head -1 "$OUT/js/core/kt.js" | grep -q "^window.KT_FORCE_PREVIEW = true;" || { echo "preview flag missing" >&2; exit 1; }
  missing=$(grep -L 'name="robots" content="noindex' $(find "$OUT" -name '*.html') || true)
  [ -z "$missing" ] || { echo "noindex missing in: $missing" >&2; exit 1; }
else
  ! head -1 "$OUT/js/core/kt.js" | grep -q "^window.KT_FORCE_PREVIEW" || { echo "preview flag leaked into production" >&2; exit 1; }
  [ ! -e "$OUT/robots.txt" ] || { echo "robots.txt must not ship to production" >&2; exit 1; }
fi

echo "built $TARGET → $OUT ($(find "$OUT" -type f | wc -l | tr -d ' ') files, commit ${COMMIT:0:7})"
