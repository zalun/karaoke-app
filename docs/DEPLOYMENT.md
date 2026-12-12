# Deployment Guide

This document describes how to build, sign, notarize, and release the HomeKaraoke app.

## Overview

Releases are built via GitHub Actions (`.github/workflows/release.yml`) when a version tag is pushed. The workflow:

1. Builds for Apple Silicon (arm64) and Intel (x64)
2. Signs with Developer ID certificate
3. Uploads signed DMG immediately (users can download right away)
4. Submits for Apple notarization (may take minutes to hours)
5. If notarization succeeds, replaces DMG with notarized version

## Creating a Release

### 1. Update Version

Update version in **all three files**:

- `package.json`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json`

### 2. Update Changelog

Add entry to `CHANGELOG.md` following [Keep a Changelog](https://keepachangelog.com/) format.

### 3. Commit and Push

```bash
git add -A
git commit -m "Bump version to X.Y.Z"
git push origin main
```

### 4. Create and Push Tag

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

### 5. Monitor Release

Watch the workflow: https://github.com/zalun/karaoke-app/actions

The release will appear at: https://github.com/zalun/karaoke-app/releases

## Local Build Script

The GitHub CI/CD workflow produces functional DMGs, but the locally-built DMG has a nicer appearance (custom background, icon arrangement). Use the `scripts/build-and-release.sh` script to build, notarize, and upload a polished DMG.

### Prerequisites

1. Apple Developer credentials configured as environment variables
2. GitHub CLI (`gh`) authenticated
3. Git tag already pushed (the script uploads to an existing release)

### Usage

```bash
# Set required environment variables
export APPLE_ID="your@email.com"
export APPLE_PASSWORD="xxxx-xxxx-xxxx-xxxx"  # App-specific password
export APPLE_TEAM_ID="DCXDSQYXM7"

# Run the build script
./scripts/build-and-release.sh v0.6.4
```

### What the Script Does

1. Validates version format (vX.Y.Z)
2. Detects architecture (Apple Silicon or Intel)
3. Builds the app with `npm run tauri build`
4. Verifies the DMG was created
5. Submits to Apple for notarization (waits for completion)
6. Staples the notarization ticket to the DMG
7. Creates the GitHub release if it doesn't exist
8. Uploads the notarized DMG to the release

### Workflow: Replacing CI Build with Local Build

After CI creates a release with its DMG:

```bash
# 1. Build and upload the nicer local DMG
./scripts/build-and-release.sh v0.6.4

# The script automatically replaces the existing DMG asset

# 2. If the release is already public, refresh the size and checksum in releases.json
gh workflow run releases-json.yml
```

## Apple Notarization

### Quick Reference: Local Notarization Commands

```bash
# 1. Set credentials (get app-specific password from appleid.apple.com)
export APPLE_ID="your@email.com"
export APPLE_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="DCXDSQYXM7"

# 2. Build WITHOUT notarization (to get a signed DMG fast)
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
npm run tauri build

# 3. Submit DMG for notarization (can take minutes to 8+ hours)
export APPLE_ID="your@email.com"
export APPLE_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="DCXDSQYXM7"

xcrun notarytool submit src-tauri/target/release/bundle/dmg/HomeKaraoke_*.dmg \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_PASSWORD" \
  --team-id "$APPLE_TEAM_ID" \
  --wait

# 4. Staple the notarization ticket to the DMG
xcrun stapler staple src-tauri/target/release/bundle/dmg/HomeKaraoke_*.dmg

# 5. Verify notarization
xcrun stapler validate src-tauri/target/release/bundle/dmg/HomeKaraoke_*.dmg

# 6. Upload to GitHub release
gh release upload vX.Y.Z src-tauri/target/release/bundle/dmg/HomeKaraoke_*.dmg --clobber
```

### Understanding Notarization

- **Signed apps**: Work on macOS but show a warning. Users must right-click → Open on first launch.
- **Notarized apps**: No warning, opens normally. Apple has scanned and approved the app.

### Notarization Timing

Apple's notarization service is unpredictable:
- Sometimes completes in 5-15 minutes
- Sometimes takes 1-8+ hours
- No way to predict or speed up

The CI workflow submits for notarization with a 30-minute timeout. If it times out, the signed DMG is still available.

### Manual Notarization (Local)

If CI notarization fails or times out, you can notarize locally:

#### Option A: Notarize DMG Directly (Recommended)

```bash
# Set credentials
export APPLE_ID="your@email.com"
export APPLE_PASSWORD="app-specific-password"  # From appleid.apple.com
export APPLE_TEAM_ID="DCXDSQYXM7"

# Submit for notarization (can take hours)
xcrun notarytool submit path/to/HomeKaraoke_X.Y.Z_aarch64.dmg \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_PASSWORD" \
  --team-id "$APPLE_TEAM_ID" \
  --wait

# Once complete, staple the ticket
xcrun stapler staple path/to/HomeKaraoke_X.Y.Z_aarch64.dmg

# Upload to release
gh release upload vX.Y.Z path/to/HomeKaraoke_X.Y.Z_aarch64.dmg --clobber
```

#### Option B: Build with Notarization

```bash
# Set credentials before building
export APPLE_ID="your@email.com"
export APPLE_PASSWORD="app-specific-password"
export APPLE_TEAM_ID="DCXDSQYXM7"

# Build (will sign and notarize automatically)
npm run tauri build

# This can take hours waiting for Apple
```

### Checking Notarization Status

```bash
# Check submission history
xcrun notarytool history \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_PASSWORD" \
  --team-id "$APPLE_TEAM_ID"

# Check specific submission
xcrun notarytool info <submission-id> \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_PASSWORD" \
  --team-id "$APPLE_TEAM_ID"
```

### Verifying Notarization

```bash
# Check if app/DMG is notarized
xcrun stapler validate path/to/HomeKaraoke.app
xcrun stapler validate path/to/HomeKaraoke_X.Y.Z_aarch64.dmg

# Check signature and notarization
spctl --assess --verbose path/to/HomeKaraoke.app
```

## Deep Link Configuration

The app uses the `homekaraoke://` URL scheme for OAuth authentication callbacks.

### macOS Configuration

Deep links are configured in `src-tauri/tauri.conf.json`:

```json
{
  "plugins": {
    "deep-link": {
      "desktop": {
        "schemes": ["homekaraoke"]
      }
    }
  }
}
```

The `tauri-plugin-deep-link` crate handles scheme registration automatically during app installation.

### macOS Entitlements

No additional entitlements are required for deep links on macOS. The scheme is registered via the app bundle's `Info.plist`.

### OAuth Callback Flow

1. User clicks "Sign In" → opens browser at website OAuth endpoint
2. User completes OAuth with provider (Google/Apple/Email)
3. Website redirects to `homekaraoke://auth/callback?access_token=...&refresh_token=...`
4. macOS launches the app (or brings it to foreground) with the URL
5. App's deep link handler emits `auth:callback` event with tokens
6. Frontend's authStore processes tokens and updates state

## Code Signing

### Required Secrets (GitHub)

Configure these in repository Settings → Secrets:

| Secret | Description |
|--------|-------------|
| `APPLE_CERTIFICATE` | Base64-encoded .p12 certificate |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the .p12 file |
| `APPLE_ID` | Apple Developer email |
| `APPLE_PASSWORD` | App-specific password (not Apple ID password) |
| `APPLE_TEAM_ID` | Team ID (e.g., DCXDSQYXM7) |
| `TAURI_SIGNING_PRIVATE_KEY` | Updater signing key (contents of `~/.tauri/homekaraoke.key`) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password of the updater signing key |
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | R2 API token with **Object Read & Write** on the `homekaraoke-releases` bucket only |

### Getting an App-Specific Password

1. Go to https://appleid.apple.com
2. Sign in → Security → App-Specific Passwords
3. Generate a new password for "HomeKaraoke Notarization"

### Local Signing Identity

The app uses: `Developer ID Application: Piotr Zalewa (DCXDSQYXM7)`

This must be installed in your Keychain for local builds.

## In-App Updates (macOS)

On macOS the "Update available" notification offers **Install & restart**. The app reads `https://github.com/zalun/karaoke-app/releases/latest/download/latest.json`, downloads the `.app.tar.gz` it points to, checks its signature against `plugins.updater.pubkey` in `tauri.conf.json`, replaces the app and restarts. Windows and Linux get a **Download** link to the release page instead.

The release workflow produces the files:

- Each macOS job staples the notarization ticket to the `.app`, packs it as `HomeKaraoke_<version>_<arch>.app.tar.gz`, signs it with `npx tauri signer sign` and uploads the archive and its `.sig`.
- `publish-release` builds `latest.json` from both signatures and uploads it before publishing. `releases/latest` ignores drafts, so apps see the manifest only once the release is public.

`scripts/build-and-release.sh` replaces only the DMG; the updater archive from CI stays.

### Signing key

Generated once with `npx tauri signer generate -w ~/.tauri/homekaraoke.key`. The public key (`homekaraoke.key.pub`) is in `tauri.conf.json`; the private key and its password are the two `TAURI_SIGNING_*` secrets.

**Keep a backup of the private key and password outside GitHub.** Installed apps accept only updates signed with this key. If it is lost, a new key needs a new public key in the app, so every existing install has to be updated by hand once.

## Release List for the Website (`releases.json`)

homekaraoke.app takes the version and the download links from `releases.json` in the Cloudflare R2 bucket `homekaraoke-releases`. The installers themselves stay on GitHub Releases.

The **Publish releases.json** workflow (`.github/workflows/releases-json.yml`) builds the whole file from the published GitHub Releases each time. `release.yml` runs it after it publishes a release. The website picks up a new file within about 20 minutes.

Run it by hand after you change a release that is already public, and check that the run passed:

```bash
gh workflow run releases-json.yml
gh run list --workflow releases-json.yml --limit 1
```

If only this job failed during a release, the release itself is fine. Re-run the job; do not rebuild the app.

### Withdrawing a release

1. Mark the bad release as a pre-release: `gh release edit vX.Y.Z --prerelease`. GitHub then treats the previous release as the latest one, so the macOS updater stops offering the bad version.
2. Run `gh workflow run releases-json.yml` and check that the run passed.
3. After about 20 minutes check the website: `curl -si https://homekaraoke.app/api/latest-version`. It must show the previous version, and `x-cache` must not be `STALE` or `SNAPSHOT`. Those two mean that the website cannot read the new file.
4. Publish a fix with a **higher** version number. Users who already installed the bad version do not go back on their own.

Never replace the files of a withdrawn version with fixed ones under the same number.

## Troubleshooting

### "The Internet connection appears to be offline" during notarization

This usually means the notarization request timed out. Apple's servers may be slow. Options:
- Wait and retry later
- Notarize locally where you can wait longer

### Notarization taking too long

Apple's notarization service is unpredictable. If CI times out:
1. Download the signed DMG from the release
2. Notarize it locally (can run overnight)
3. Staple and re-upload

### "Record not found" when stapling

You're trying to staple something that wasn't notarized, or the wrong file. Make sure you notarize the same file you're trying to staple.

### App re-signed, notarization lost

If you rebuild after notarizing, the new signature invalidates the notarization. Always notarize the **final** DMG, not intermediate builds.

## Build Targets

| Target | Architecture | For |
|--------|--------------|-----|
| `aarch64-apple-darwin` | arm64 | Apple Silicon (M1/M2/M3/M4) |
| `x86_64-apple-darwin` | x64 | Intel Macs |

### Building for Specific Target

```bash
# Apple Silicon
npm run tauri build -- --target aarch64-apple-darwin

# Intel
npm run tauri build -- --target x86_64-apple-darwin
```

## Output Locations

After building:

- **App bundle**: `src-tauri/target/release/bundle/macos/HomeKaraoke.app`
- **DMG**: `src-tauri/target/release/bundle/dmg/HomeKaraoke_X.Y.Z_<arch>.dmg`

For cross-compilation:

- `src-tauri/target/aarch64-apple-darwin/release/bundle/...`
- `src-tauri/target/x86_64-apple-darwin/release/bundle/...`
