## Why

The website asks the GitHub API for the latest release. Without a token GitHub allows 60 requests per hour per IP address, and when it refuses, the website has no download links.

## What Changes

- A generator builds `releases.json` from the published GitHub Releases.
- A workflow uploads it to Cloudflare R2 after each release, and on demand.
- The update check is tested against a real website response.

Installers, updater archives and `latest.json` stay on GitHub Releases.

## Impact

- `scripts/build-releases-json.mjs`, `.github/workflows/releases-json.yml`, `.github/workflows/release.yml`, `docs/DEPLOYMENT.md`
- New repository secrets: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
