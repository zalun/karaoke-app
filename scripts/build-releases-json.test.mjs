import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildReleasesJson, compareTags } from "./build-releases-json.mjs";

const SHA = "a".repeat(64);

function asset(name, overrides = {}) {
  return {
    name,
    state: "uploaded",
    size: 10,
    digest: `sha256:${SHA}`,
    browser_download_url: `https://github.com/zalun/karaoke-app/releases/download/x/${name}`,
    ...overrides,
  };
}

function release(tag, overrides = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: "2026-12-03T11:57:29Z",
    body: "Notes",
    html_url: `https://github.com/zalun/karaoke-app/releases/tag/${tag}`,
    assets: [asset("HomeKaraoke_aarch64.dmg")],
    ...overrides,
  };
}

describe("compareTags", () => {
  it("orders by version number, not by text", () => {
    const tags = ["v0.9.1", "v0.10.1", "v0.5.8-beta", "v0.5.8", "v0.10.0", "v0.11.0-rc2", "v0.11.0-rc10"];
    expect(tags.sort(compareTags)).toEqual([
      "v0.11.0-rc10",
      "v0.11.0-rc2",
      "v0.10.1",
      "v0.10.0",
      "v0.9.1",
      "v0.5.8",
      "v0.5.8-beta",
    ]);
  });

  it("rejects a tag that is not a version", () => {
    expect(() => compareTags("nightly", "v1.0.0")).toThrow('"nightly" is not a version');
  });
});

describe("buildReleasesJson", () => {
  it("describes a release and its installers", () => {
    expect(buildReleasesJson([release("v0.10.1")])).toEqual({
      schemaVersion: 1,
      releases: [
        {
          version: "0.10.1",
          publishedAt: "2026-12-03T11:57:29Z",
          notes: "Notes",
          releaseUrl: "https://github.com/zalun/karaoke-app/releases/tag/v0.10.1",
          installers: [
            {
              filename: "HomeKaraoke_aarch64.dmg",
              url: "https://github.com/zalun/karaoke-app/releases/download/x/HomeKaraoke_aarch64.dmg",
              size: 10,
              sha256: SHA,
            },
          ],
        },
      ],
    });
  });

  it("puts the highest version first even when an older branch was published last", () => {
    const { releases } = buildReleasesJson([release("v0.9.2"), release("v0.10.1")]);
    expect(releases.map((r) => r.version)).toEqual(["0.10.1", "0.9.2"]);
  });

  it("leaves out drafts, pre-releases and releases without installers", () => {
    const { releases } = buildReleasesJson([
      release("v0.12.0", { draft: true }),
      release("v0.11.1", { prerelease: true }),
      release("v0.11.0", { assets: [asset("latest.json")] }),
      release("v0.10.1"),
    ]);
    expect(releases.map((r) => r.version)).toEqual(["0.10.1"]);
  });

  it("lists only finished installer files", () => {
    const { releases } = buildReleasesJson([
      release("v0.10.1", {
        assets: [
          asset("a.dmg"),
          asset("b.AppImage"),
          asset("half-uploaded.msi", { state: "starter" }),
          asset("a.app.tar.gz"),
          asset("a.app.tar.gz.sig"),
          asset("latest.json"),
        ],
      }),
    ]);
    expect(releases[0].installers.map((i) => i.filename)).toEqual(["a.dmg", "b.AppImage"]);
  });

  it("fails rather than publish an installer without a checksum", () => {
    const input = [release("v0.10.1", { assets: [asset("a.dmg", { digest: null })] })];
    expect(() => buildReleasesJson(input)).toThrow("no SHA-256 for a.dmg");
  });

  it("fails rather than publish an empty list", () => {
    expect(() => buildReleasesJson([])).toThrow("No published release with installers");
  });

  it("fails when the required release is missing", () => {
    const input = [release("v0.10.1")];
    expect(() => buildReleasesJson(input, "v0.11.0")).toThrow("v0.11.0 is not published");
    expect(() => buildReleasesJson(input, "v0.10.1")).not.toThrow();
  });
});

describe("command line", () => {
  // The input shape of `gh api --paginate --slurp`: an array of pages.
  const pages = JSON.stringify([[release("v0.10.1")], [release("v0.9.1")]]);
  const run = (...args) =>
    spawnSync(process.execPath, ["scripts/build-releases-json.mjs", ...args], {
      input: pages,
      encoding: "utf8",
    });

  it("joins the pages and prints the list", () => {
    // The workflow passes an empty tag when it is run by hand.
    const { status, stdout } = run("");
    expect(status).toBe(0);
    expect(JSON.parse(stdout).releases.map((r) => r.version)).toEqual(["0.10.1", "0.9.1"]);
  });

  it("exits with an error when the required release is missing", () => {
    const { status, stdout } = run("v0.11.0");
    expect(status).toBe(1);
    expect(stdout).toBe("");
  });
});
