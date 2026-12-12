# release-list Specification

## Purpose
Give the website one static list of published releases, so it does not depend on the GitHub API.

## Requirements
### Requirement: Published release list
After a release is public, the release workflow SHALL publish `releases.json`, built from the published GitHub Releases, to the R2 bucket `homekaraoke-releases`.

#### Scenario: Release published
- **WHEN** `publish-release` made a release public
- **THEN** `releases.json` lists it first if it has the highest version, with its release page and the URL, size and SHA-256 of each installer

#### Scenario: Optional build failed
- **WHEN** the Windows build failed and the release was published without Windows installers
- **THEN** `releases.json` lists only the installers that exist

#### Scenario: Upload failed
- **WHEN** `releases.json` cannot be built or uploaded
- **THEN** the job fails, the previous file stays in place, and the job can run again without building the app

#### Scenario: Release withdrawn
- **WHEN** a release is marked as a pre-release and the "Publish releases.json" workflow runs
- **THEN** `releases.json` no longer lists that release
