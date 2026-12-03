use log::{debug, error, info, warn};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Error type for update-related commands.
#[derive(Error, Debug)]
pub enum UpdateError {
    #[error("Network error: {0}")]
    Network(String),

    #[error("Failed to parse response: {0}")]
    Parse(String),

    #[error("No releases found")]
    NoReleases,

    #[error("{0}")]
    Install(String),
}

impl Serialize for UpdateError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;

        let mut state = serializer.serialize_struct("UpdateError", 2)?;

        let error_type = match self {
            UpdateError::Network(_) => "network",
            UpdateError::Parse(_) => "parse",
            UpdateError::NoReleases => "no_releases",
            UpdateError::Install(_) => "install",
        };

        state.serialize_field("type", error_type)?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}

/// Information about an available update
#[derive(Debug, Serialize, Deserialize)]
pub struct UpdateInfo {
    /// Latest version tag (e.g., "v0.6.0")
    pub latest_version: String,
    /// Current app version
    pub current_version: String,
    /// Whether an update is available
    pub update_available: bool,
    /// URL to the release page
    pub release_url: String,
    /// URL to download the release (or homekaraoke.app)
    pub download_url: String,
    /// Release name/title (optional)
    pub release_name: Option<String>,
    /// Whether this platform can install the update in-app (macOS only)
    pub can_install: bool,
}

/// GitHub release response (simplified)
#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    name: Option<String>,
    html_url: String,
}

/// Cached version API response from homekaraoke.app
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedVersionResponse {
    /// Version tag (e.g., "0.5.9" or "v0.5.9")
    version: String,
    /// Published timestamp (present in API but unused by client)
    #[serde(default)]
    _published_at: Option<String>,
    /// URL to the GitHub release page
    release_url: String,
}

/// Cached version endpoint URL
const CACHED_VERSION_ENDPOINT: &str = "https://homekaraoke.app/api/latest-version";

/// Allowed prefix for release URLs (security validation)
const ALLOWED_RELEASE_PREFIX: &str = "https://github.com/zalun/karaoke-app/";

/// Parsed version with optional pre-release suffix
#[derive(Debug, PartialEq, Eq)]
struct ParsedVersion {
    major: u32,
    minor: u32,
    patch: u32,
    /// None = stable release, Some(suffix) = pre-release (beta, alpha, rc1, etc.)
    prerelease: Option<String>,
}

/// Split a pre-release string into alphabetic prefix and numeric suffix
/// e.g., "rc10" -> ("rc", Some(10)), "beta" -> ("beta", None)
fn split_prerelease(s: &str) -> (&str, Option<u32>) {
    let num_start = s.find(|c: char| c.is_ascii_digit());
    match num_start {
        Some(idx) => {
            let (prefix, num_str) = s.split_at(idx);
            let num = num_str.parse::<u32>().ok();
            (prefix, num)
        }
        None => (s, None),
    }
}

/// Compare pre-release strings with numeric suffix awareness
/// e.g., "rc2" < "rc10", "beta" < "rc", "alpha1" < "alpha2"
fn compare_prerelease(a: &str, b: &str) -> std::cmp::Ordering {
    let (prefix_a, num_a) = split_prerelease(a);
    let (prefix_b, num_b) = split_prerelease(b);

    // Compare prefixes first (alphabetically)
    match prefix_a.cmp(prefix_b) {
        std::cmp::Ordering::Equal => {
            // Same prefix, compare numeric suffixes
            // None < Some (e.g., "beta" < "beta1")
            match (num_a, num_b) {
                (None, None) => std::cmp::Ordering::Equal,
                (None, Some(_)) => std::cmp::Ordering::Less,
                (Some(_), None) => std::cmp::Ordering::Greater,
                (Some(a), Some(b)) => a.cmp(&b),
            }
        }
        other => other,
    }
}

impl PartialOrd for ParsedVersion {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ParsedVersion {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        // Compare major.minor.patch first
        match (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch)) {
            std::cmp::Ordering::Equal => {
                // Same version numbers - compare pre-release
                // Stable (None) > pre-release (Some)
                // e.g., 0.5.1 > 0.5.1-beta
                match (&self.prerelease, &other.prerelease) {
                    (None, None) => std::cmp::Ordering::Equal,
                    (None, Some(_)) => std::cmp::Ordering::Greater, // stable > prerelease
                    (Some(_), None) => std::cmp::Ordering::Less,    // prerelease < stable
                    (Some(a), Some(b)) => compare_prerelease(a, b),
                }
            }
            other => other,
        }
    }
}

/// Parse a version string (e.g., "v0.5.1-beta" -> ParsedVersion)
/// Returns None if parsing fails
fn parse_version(version: &str) -> Option<ParsedVersion> {
    let v = version.trim_start_matches('v');
    // Split on first '-' to separate version from pre-release suffix
    let (version_part, prerelease) = match v.split_once('-') {
        Some((ver, pre)) => (ver, Some(pre.to_string())),
        None => (v, None),
    };

    let parts: Vec<&str> = version_part.split('.').collect();

    let (major, minor, patch) = if parts.len() >= 3 {
        (
            parts[0].parse().ok()?,
            parts[1].parse().ok()?,
            parts[2].parse().ok()?,
        )
    } else if parts.len() == 2 {
        (parts[0].parse().ok()?, parts[1].parse().ok()?, 0)
    } else {
        return None;
    };

    Some(ParsedVersion {
        major,
        minor,
        patch,
        prerelease,
    })
}

/// Compare two versions, returns true if `latest` is newer than `current`
fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_version(current), parse_version(latest)) {
        (Some(curr), Some(lat)) => lat > curr,
        _ => false, // If parsing fails, assume no update
    }
}

/// Try to fetch version info from the cached endpoint at homekaraoke.app
async fn fetch_from_cache(client: &reqwest::Client) -> Option<(String, String)> {
    let response = match client
        .get(CACHED_VERSION_ENDPOINT)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            debug!("update_check: cache endpoint network error: {}", e);
            return None;
        }
    };

    if !response.status().is_success() {
        debug!(
            "update_check: cache endpoint returned status {}",
            response.status()
        );
        return None;
    }

    let cached: CachedVersionResponse = match response.json().await {
        Ok(c) => c,
        Err(e) => {
            debug!("update_check: failed to parse cache response: {}", e);
            return None;
        }
    };

    // Validate response data
    if !is_valid_cached_response(&cached.version, &cached.release_url) {
        debug!(
            "update_check: invalid cache response - version: '{}', url: '{}'",
            cached.version, cached.release_url
        );
        return None;
    }

    debug!(
        "update_check: got cached version {} (cache endpoint)",
        cached.version
    );
    Some((cached.version, cached.release_url))
}

/// Fetch version info directly from GitHub API (fallback)
async fn fetch_from_github(client: &reqwest::Client) -> Result<(String, String, Option<String>), UpdateError> {
    let response = client
        .get("https://api.github.com/repos/zalun/karaoke-app/releases/latest")
        .send()
        .await
        .map_err(|e| {
            warn!("update_check: GitHub API network error: {}", e);
            UpdateError::Network(e.to_string())
        })?;

    if !response.status().is_success() {
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(UpdateError::NoReleases);
        }
        return Err(UpdateError::Network(format!(
            "GitHub API returned status {}",
            response.status()
        )));
    }

    let release: GitHubRelease = response.json().await.map_err(|e| {
        warn!("update_check: failed to parse GitHub response: {}", e);
        UpdateError::Parse(e.to_string())
    })?;

    debug!(
        "update_check: got version {} from GitHub API",
        release.tag_name
    );
    Ok((release.tag_name, release.html_url, release.name))
}

#[tauri::command]
pub async fn update_check() -> Result<UpdateInfo, UpdateError> {
    let current_version = env!("CARGO_PKG_VERSION");
    debug!("update_check: current version = {}", current_version);

    let client = reqwest::Client::builder()
        .user_agent(format!(
            "HomeKaraoke-App/{} (+https://github.com/zalun/karaoke-app)",
            env!("CARGO_PKG_VERSION")
        ))
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| UpdateError::Network(e.to_string()))?;

    // Try cached endpoint first (avoids GitHub API rate limits)
    let (latest_version, release_url, release_name) =
        if let Some((version, url)) = fetch_from_cache(&client).await {
            // Cached endpoint doesn't provide release name
            (normalize_version(&version), url, None)
        } else {
            // Fall back to GitHub API
            debug!("update_check: cache unavailable, falling back to GitHub API");
            fetch_from_github(&client).await?
        };

    let update_available = is_newer_version(current_version, &latest_version);

    if update_available {
        info!(
            "update_check: update available! {} -> {}",
            current_version, latest_version
        );
    } else {
        debug!("update_check: already on latest version");
    }

    Ok(UpdateInfo {
        latest_version,
        current_version: current_version.to_string(),
        update_available,
        release_url: release_url.clone(),
        download_url: release_url,
        release_name,
        can_install: CAN_INSTALL_IN_APP,
    })
}

/// Only macOS releases ship signed updater archives (see release.yml)
const CAN_INSTALL_IN_APP: bool = cfg!(target_os = "macos");

/// Download progress sent to the frontend while an update downloads
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DownloadProgress {
    /// Bytes downloaded so far
    pub downloaded: u64,
    /// Size of the download, when the server reports it
    pub total: Option<u64>,
}

/// Without a known size, report progress every 1 MB
const PROGRESS_STEP_UNKNOWN_TOTAL: u64 = 1024 * 1024;

/// Whether progress moved far enough since `before` to report it: one more
/// whole percent of `total`, or one more MB when the size is unknown
fn progress_worth_reporting(before: u64, now: u64, total: Option<u64>) -> bool {
    match total {
        Some(total) if total > 0 => before * 100 / total != now * 100 / total,
        _ => before / PROGRESS_STEP_UNKNOWN_TOTAL != now / PROGRESS_STEP_UNKNOWN_TOTAL,
    }
}

/// Download, verify and install the latest release from the updater endpoint,
/// sending download progress to `on_progress`.
/// The new version runs after `update_restart`.
#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    on_progress: tauri::ipc::Channel<DownloadProgress>,
) -> Result<(), UpdateError> {
    use tauri_plugin_updater::UpdaterExt;

    let install_err = |e: tauri_plugin_updater::Error| {
        error!("update_install: {}", e);
        UpdateError::Install(e.to_string())
    };

    let update = app
        .updater()
        .map_err(install_err)?
        .check()
        .await
        .map_err(install_err)?
        .ok_or_else(|| {
            warn!("update_install: updater endpoint has no newer version");
            UpdateError::Install("the update server does not offer a newer version yet".to_string())
        })?;

    info!(
        "update_install: installing {} -> {}",
        update.current_version, update.version
    );
    // Log progress every 10 MB rather than per chunk, to keep the log readable
    const PROGRESS_LOG_STEP: u64 = 10 * 1024 * 1024;
    let mut downloaded: u64 = 0;
    // Report the failure to send progress once; the download itself goes on
    let mut progress_send_failed = false;
    update
        .download_and_install(
            |chunk, total| {
                let before = downloaded;
                downloaded += chunk as u64;
                if downloaded / PROGRESS_LOG_STEP > before / PROGRESS_LOG_STEP {
                    debug!("update_install: downloaded {} of {:?} bytes", downloaded, total);
                }
                if progress_worth_reporting(before, downloaded, total) {
                    if let Err(e) = on_progress.send(DownloadProgress { downloaded, total }) {
                        if !progress_send_failed {
                            warn!("update_install: could not send download progress: {}", e);
                            progress_send_failed = true;
                        }
                    }
                }
            },
            || info!("update_install: download finished"),
        )
        .await
        .map_err(install_err)?;

    info!("update_install: installed {}", update.version);
    Ok(())
}

/// Restart the app into the freshly installed version
#[tauri::command]
pub fn update_restart(app: tauri::AppHandle) {
    info!("update_restart: restarting");
    app.restart();
}

/// Normalize version string to always have "v" prefix
fn normalize_version(version: &str) -> String {
    if version.starts_with('v') {
        version.to_string()
    } else {
        format!("v{}", version)
    }
}

/// Validate that a release URL is from the trusted repository
fn is_valid_release_url(url: &str) -> bool {
    url.starts_with(ALLOWED_RELEASE_PREFIX)
}

/// Validate cached response data
fn is_valid_cached_response(version: &str, release_url: &str) -> bool {
    !version.trim().is_empty()
        && !release_url.trim().is_empty()
        && is_valid_release_url(release_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_is_reported_once_per_percent_of_a_known_total() {
        assert!(!progress_worth_reporting(0, 9, Some(1000)));
        assert!(progress_worth_reporting(9, 10, Some(1000)));
        assert!(!progress_worth_reporting(10, 19, Some(1000)));
        assert!(progress_worth_reporting(990, 1000, Some(1000)));
    }

    #[test]
    fn progress_is_reported_once_per_mb_without_a_total() {
        let mb = PROGRESS_STEP_UNKNOWN_TOTAL;
        assert!(!progress_worth_reporting(0, mb - 1, None));
        assert!(progress_worth_reporting(mb - 1, mb, None));
        // A zero total counts as unknown instead of dividing by zero
        assert!(progress_worth_reporting(mb - 1, mb, Some(0)));
    }

    #[test]
    fn test_parse_version() {
        // Basic versions
        let v = parse_version("v0.5.1").unwrap();
        assert_eq!((v.major, v.minor, v.patch), (0, 5, 1));
        assert_eq!(v.prerelease, None);

        let v = parse_version("0.5.1").unwrap();
        assert_eq!((v.major, v.minor, v.patch), (0, 5, 1));
        assert_eq!(v.prerelease, None);

        // Pre-release versions
        let v = parse_version("v0.5.1-beta").unwrap();
        assert_eq!((v.major, v.minor, v.patch), (0, 5, 1));
        assert_eq!(v.prerelease, Some("beta".to_string()));

        let v = parse_version("v1.0.0-rc1").unwrap();
        assert_eq!((v.major, v.minor, v.patch), (1, 0, 0));
        assert_eq!(v.prerelease, Some("rc1".to_string()));

        // Two-part version
        let v = parse_version("v0.6").unwrap();
        assert_eq!((v.major, v.minor, v.patch), (0, 6, 0));

        // Invalid
        assert!(parse_version("invalid").is_none());
    }

    #[test]
    fn test_is_newer_version() {
        // Basic version comparisons
        assert!(is_newer_version("v0.5.1", "v0.5.2"));
        assert!(is_newer_version("v0.5.1", "v0.6.0"));
        assert!(is_newer_version("v0.5.1", "v1.0.0"));
        assert!(!is_newer_version("v0.5.2", "v0.5.1"));
        assert!(!is_newer_version("v0.5.1", "v0.5.1"));

        // Pre-release comparisons: stable > pre-release for same version
        assert!(is_newer_version("v0.5.1-beta", "v0.5.1")); // stable is newer than beta
        assert!(!is_newer_version("v0.5.1", "v0.5.1-beta")); // beta is not newer than stable
        assert!(is_newer_version("v0.5.1-alpha", "v0.5.1-beta")); // beta > alpha (alphabetical)

        // Pre-release of newer version is still newer
        assert!(is_newer_version("v0.5.0", "v0.5.1-beta")); // 0.5.1-beta > 0.5.0

        // Numeric suffix comparisons (rc2 < rc10, not alphabetical)
        assert!(is_newer_version("v1.0.0-rc2", "v1.0.0-rc10")); // rc10 > rc2
        assert!(is_newer_version("v1.0.0-rc1", "v1.0.0-rc2")); // rc2 > rc1
        assert!(is_newer_version("v1.0.0-beta1", "v1.0.0-beta2")); // beta2 > beta1
        assert!(!is_newer_version("v1.0.0-rc10", "v1.0.0-rc2")); // rc2 is not newer than rc10
    }

    #[test]
    fn test_normalize_version() {
        // Without v prefix
        assert_eq!(normalize_version("0.5.9"), "v0.5.9");
        assert_eq!(normalize_version("1.0.0"), "v1.0.0");
        assert_eq!(normalize_version("0.5.9-beta"), "v0.5.9-beta");

        // With v prefix (should remain unchanged)
        assert_eq!(normalize_version("v0.5.9"), "v0.5.9");
        assert_eq!(normalize_version("v1.0.0"), "v1.0.0");
        assert_eq!(normalize_version("v0.5.9-beta"), "v0.5.9-beta");
    }

    #[test]
    fn test_is_valid_release_url() {
        // Valid URLs
        assert!(is_valid_release_url(
            "https://github.com/zalun/karaoke-app/releases/tag/v0.5.9"
        ));
        assert!(is_valid_release_url(
            "https://github.com/zalun/karaoke-app/releases/download/v0.5.9/HomeKaraoke.dmg"
        ));

        // Invalid URLs - wrong domain
        assert!(!is_valid_release_url("https://github.com/other/repo/releases"));
        assert!(!is_valid_release_url("https://evil.com/zalun/karaoke-app/"));
        assert!(!is_valid_release_url("http://github.com/zalun/karaoke-app/")); // HTTP not HTTPS

        // Invalid URLs - malicious attempts
        assert!(!is_valid_release_url(
            "https://github.com/zalun/karaoke-app-malicious/releases"
        ));
        assert!(!is_valid_release_url("https://github.com/malicious/karaoke-app/"));
    }

    #[test]
    fn test_is_valid_cached_response() {
        let valid_url = "https://github.com/zalun/karaoke-app/releases/tag/v0.5.9";

        // Valid responses
        assert!(is_valid_cached_response("0.5.9", valid_url));
        assert!(is_valid_cached_response("v0.5.9", valid_url));

        // Invalid - empty version
        assert!(!is_valid_cached_response("", valid_url));
        assert!(!is_valid_cached_response("   ", valid_url));

        // Invalid - empty URL
        assert!(!is_valid_cached_response("0.5.9", ""));
        assert!(!is_valid_cached_response("0.5.9", "   "));

        // Invalid - untrusted URL
        assert!(!is_valid_cached_response(
            "0.5.9",
            "https://evil.com/releases"
        ));
        assert!(!is_valid_cached_response(
            "0.5.9",
            "https://github.com/other/repo/releases"
        ));
    }

    #[test]
    fn test_cached_version_response_deserialization() {
        // Test JSON deserialization with camelCase
        let json = r#"{
            "version": "0.5.9",
            "publishedAt": "2026-01-01T00:00:00Z",
            "releaseUrl": "https://github.com/zalun/karaoke-app/releases/tag/v0.5.9"
        }"#;

        let response: CachedVersionResponse = serde_json::from_str(json).unwrap();
        assert_eq!(response.version, "0.5.9");
        assert_eq!(
            response.release_url,
            "https://github.com/zalun/karaoke-app/releases/tag/v0.5.9"
        );

        // Test without optional publishedAt field
        let json_minimal = r#"{
            "version": "0.5.9",
            "releaseUrl": "https://github.com/zalun/karaoke-app/releases/tag/v0.5.9"
        }"#;

        let response: CachedVersionResponse = serde_json::from_str(json_minimal).unwrap();
        assert_eq!(response.version, "0.5.9");
    }
}
