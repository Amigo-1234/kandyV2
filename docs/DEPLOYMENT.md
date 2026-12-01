# Deployment — GitHub → cPanel

Static site, no compile step. GitHub Actions assembles the public files with
`scripts/build-site.sh` and uploads them to cPanel over SSH (rsync) or FTPS.

## Branches

| Branch | Deploys to | When |
| --- | --- | --- |
| `feature/<name>` | `https://preview.kandystreats.com.ng/branches/<name>/` | every push |
| `develop` | `https://preview.kandystreats.com.ng/` | every push |
| `main` | `https://kandystreats.com.ng/` | push/merge, **only** if `PRODUCTION_DEPLOY_ENABLED=true` **and** a reviewer approves the `production` environment |

Flow: `feature/*` → PR into `develop` (management reviews on preview) → PR
`develop` → `main` when approved. Never commit straight to `main`.

## What the preview build changes

`scripts/build-site.sh preview` produces the same files as production plus:

- `window.KT_FORCE_PREVIEW = true` at the top of `js/core/kt.js`, which turns
  on the **read-only guard** (`js/services/preview-guard.js`): no inserts,
  updates or deletes, no write RPCs (checkout, wallet payment, refunds, role
  changes…), no Edge Functions (Paystack, wallet funding, staff creation,
  email), no sign-up, password reset or uploads. Reads and sign-in work.
  The guard also switches on for any `preview.*` hostname on its own.
- an amber "Preview site" banner on every page, including admin;
- `<meta name="robots" content="noindex,nofollow">` on every page and a
  `robots.txt` that disallows everything.

The preview still **reads the production Supabase project** (menu, the
reviewer's own orders). The guard is a safety net against accidental writes,
not a security boundary. For full isolation, create a separate staging
Supabase project later and point the preview build at it.

## GitHub setup (Settings → Environments)

Create two environments, `preview` and `production`.

**Variables** (per environment)

| Name | preview | production |
| --- | --- | --- |
| `DEPLOY_PROTOCOL` | `ssh` or `ftps` | `ssh` or `ftps` |
| `SITE_URL` | `https://preview.kandystreats.com.ng` | `https://kandystreats.com.ng` |

**Secrets** (per environment, only those for the chosen protocol)

| Name | Used by | Value |
| --- | --- | --- |
| `DEPLOY_HOST` | ssh | SSH hostname |
| `DEPLOY_PORT` | ssh | SSH port (often not 22 on shared hosting) |
| `DEPLOY_USER` | ssh | cPanel username |
| `DEPLOY_SSH_KEY` | ssh | private key (deploy-only key, no passphrase) |
| `DEPLOY_KNOWN_HOSTS` | ssh | output of `ssh-keyscan -p PORT HOST`, verified against the server fingerprint |
| `DEPLOY_PATH` | ssh | absolute docroot, e.g. preview `/home/kandystr/public_html/preview.kandystreats.com.ng` |
| `FTP_SERVER` | ftps | FTP hostname |
| `FTP_USERNAME` / `FTP_PASSWORD` | ftps | a dedicated FTP account |
| `FTP_SERVER_DIR` | ftps | target dir relative to that account's home, ending in `/` (usually `./`) |
| `PREVIEW_BASIC_AUTH` | preview verify step | `user:password` of the preview password protection |

**Repository variable**: `PRODUCTION_DEPLOY_ENABLED` — leave unset until the
production baseline has been verified (below).

**Production environment protection**: required reviewer = the owner;
deployment branches = `main` only.

## Safety built into the workflow

- Only an allowlist of public files is ever uploaded (`index.html`, `pages/`,
  `admin/`, `css/`, `js/`, `assets/`, `sw.js`, `manifest.webmanifest`).
- `.htaccess`, `.htpasswd`, `.well-known/`, `cgi-bin/`, `.user.ini`,
  `php.ini` and `error_log` are never overwritten or deleted.
- Preview deploys mirror exactly (stale files removed, except `branches/`).
  **Production deploys never delete anything** — they only add or overwrite.
- Smartweb forces subdomain docroots inside `public_html`, so the preview
  lives in `public_html/preview.kandystreats.com.ng`. That folder's own
  `.htaccess` (template: `deploy/preview.htaccess`) cancels the live site's
  WordPress/SpeedyCache rules, refuses requests not addressed to
  `preview.kandystreats.com.ng`, and disables caching. The workflow refuses
  any other preview path inside `public_html`, and a production path not
  ending in `/public_html`.
- Production deploys never delete, so they cannot remove the preview folder
  or the WordPress install that share `public_html`.
- After upload it fetches `/version.json` and fails unless the new commit is live.

## Rollback

1. **Fastest:** Actions → Deploy → Run workflow → choose target and enter
   the last good commit SHA or tag. The same safety rules apply; production
   still needs approval.
2. **Git:** `git revert` the bad merge on `develop`/`main` and push.
3. **Server copy (SSH only):** each root deploy first saves
   `~/deploy-backups/<env>/<time>-<sha>.tar.gz` (last 5 preview, 3 production).
   Restore with `tar -xzf <file> -C <docroot>`.

Tag production releases (`git tag release-YYYY-MM-DD`) so rollback targets
are easy to find.

## Before the first production deploy

1. Take a full cPanel backup of `public_html`.
2. Compare the live files with `main` (`scripts/build-site.sh production dist`
   then diff against the downloaded backup) and reconcile any difference.
3. Set `PRODUCTION_DEPLOY_ENABLED=true`, merge, approve, and check the site.
