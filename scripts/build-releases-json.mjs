#!/usr/bin/env node
// Builds releases.json, the list of published releases that homekaraoke.app reads.
//
// Usage: gh api --paginate --slurp "repos/OWNER/REPO/releases?per_page=100" \
//          | node scripts/build-releases-json.mjs [REQUIRED_TAG] > releases.json
//
// The whole file is rebuilt from GitHub on every run. There is no old copy to
// merge with, so a re-run, a replaced DMG or a withdrawn release all come out right.

import { pathToFileURL } from "node:url";

const INSTALLER = /\.(dmg|deb|rpm|appimage|exe|msi)$/i;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function parseVersion(tag) {
  const match = VERSION.exec(tag);
  if (!match) throw new Error(`Release tag "${tag}" is not a version`);
  return {
    numbers: match.slice(1, 4).map(Number),
    prerelease: match[4] ?? null,
  };
}

/** Newest first. A final version comes before its own pre-releases. */
export function compareTags(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (left.numbers[i] !== right.numbers[i]) return right.numbers[i] - left.numbers[i];
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return -1;
  if (right.prerelease === null) return 1;
  return right.prerelease.localeCompare(left.prerelease, "en", { numeric: true });
}

function toInstaller(tag, asset) {
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1];
  if (!sha256) throw new Error(`${tag}: GitHub gives no SHA-256 for ${asset.name}`);
  return {
    filename: asset.name,
    url: asset.browser_download_url,
    size: asset.size,
    sha256,
  };
}

/**
 * @param githubReleases releases as the GitHub REST API returns them
 * @param requiredTag fail unless this release is in the result
 */
export function buildReleasesJson(githubReleases, requiredTag) {
  const releases = githubReleases
    .filter((release) => !release.draft && !release.prerelease)
    .sort((a, b) => compareTags(a.tag_name, b.tag_name))
    .map((release) => ({
      version: release.tag_name.replace(/^v/, ""),
      publishedAt: release.published_at,
      notes: release.body ?? "",
      releaseUrl: release.html_url,
      installers: release.assets
        .filter((asset) => asset.state === "uploaded" && INSTALLER.test(asset.name))
        .map((asset) => toInstaller(release.tag_name, asset)),
    }))
    .filter((release) => release.installers.length > 0);

  if (releases.length === 0) throw new Error("No published release with installers");
  if (requiredTag && !releases.some((r) => r.version === requiredTag.replace(/^v/, ""))) {
    throw new Error(`Release ${requiredTag} is not published or has no installers`);
  }
  return { schemaVersion: 1, releases };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  // --slurp wraps the pages in one array, so there is one level to flatten.
  const releases = JSON.parse(input).flat();
  console.log(JSON.stringify(buildReleasesJson(releases, process.argv[2]), null, 2));
}
