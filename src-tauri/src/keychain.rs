//! Secure token storage using the operating system's keychain/credential manager.
//!
//! On macOS: Uses Keychain (`apple-native` feature)
//! On Windows: Uses Credential Manager (`windows-native` feature)
//! On Linux: No backend is compiled in. `Cargo.toml` sets `default-features = false`
//! and adds no Linux store feature, so `keyring` falls back to its mock store, which
//! its own docs describe as non-persistent. Read from the manifest, not yet confirmed
//! on a Linux build. See issue #240.
//!
//! The access and refresh tokens are stored in chunks of at most `CHUNK_CHARS`
//! characters, under the account names `access_token`, `access_token.1`, and so on,
//! because Windows caps the size of one credential (#257). `expires_at` is one entry.

use keyring::Entry;
use log::{debug, error, info};
use serde::{Deserialize, Serialize};
use thiserror::Error;

const SERVICE_NAME: &str = "app.homekaraoke";
const ACCESS_TOKEN_KEY: &str = "access_token";
const REFRESH_TOKEN_KEY: &str = "refresh_token";
const EXPIRES_AT_KEY: &str = "expires_at";

#[derive(Debug, Error)]
pub enum KeychainError {
    #[error("Keychain access error: {0}")]
    Access(String),
    #[error("Token not found")]
    NotFound,
    #[error("Invalid token format")]
    InvalidFormat,
}

impl From<keyring::Error> for KeychainError {
    fn from(err: keyring::Error) -> Self {
        match err {
            keyring::Error::NoEntry => KeychainError::NotFound,
            _ => KeychainError::Access(err.to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: i64,
}

/// Longest value, in characters, stored in one keychain entry. Windows Credential Manager
/// holds at most 2560 bytes per credential and `keyring` writes passwords as UTF-16, so a
/// single entry fits 1280 UTF-16 units. A Supabase access token from a Google sign-in is
/// longer than that (#257), so tokens are split across several entries. Tokens are ASCII
/// (one UTF-16 unit per character), so 1000 characters stay under the limit.
const CHUNK_CHARS: usize = 1000;

/// Keychain account name of chunk `index` of `key`. Chunk 0 uses the plain key, so a
/// token stored before chunking existed still reads back as a one-chunk value.
fn chunk_key(key: &str, index: usize) -> String {
    if index == 0 {
        key.to_string()
    } else {
        format!("{key}.{index}")
    }
}

/// Split `value` into pieces of at most `max_chars` characters. An empty value gives one
/// empty piece, so chunk 0 always exists.
fn split_chunks(value: &str, max_chars: usize) -> Vec<String> {
    let chars: Vec<char> = value.chars().collect();
    if chars.is_empty() {
        return vec![String::new()];
    }
    chars.chunks(max_chars).map(|c| c.iter().collect()).collect()
}

/// Store `value` under `key`, split into chunks, and delete chunks left over from a
/// longer value stored before.
///
/// The write is not atomic: chunk 0 is replaced before the others. If any step fails,
/// every chunk of `key` is deleted (best effort), so a failed store leaves no value
/// rather than old and new chunks mixed into a corrupt token.
fn store_chunked(service: &str, key: &str, value: &str) -> Result<(), KeychainError> {
    let chunks = split_chunks(value, CHUNK_CHARS);
    let result = chunks
        .iter()
        .enumerate()
        .try_for_each(|(index, chunk)| {
            Entry::new(service, &chunk_key(key, index))?
                .set_password(chunk)
                .map_err(|e| {
                    error!("Failed to store chunk {} of {} ({} chunks): {}", index, key, chunks.len(), e);
                    KeychainError::from(e)
                })
        })
        .and_then(|()| delete_chunks_from(service, key, chunks.len()));
    if result.is_err() {
        if let Err(e) = delete_chunks_from(service, key, 0) {
            error!("Failed to remove partly stored {}: {}", key, e);
        }
    }
    result
}

/// Read a value stored by `store_chunked`. Returns None when chunk 0 is missing.
/// Reading stops at the first missing chunk.
fn get_chunked(service: &str, key: &str) -> Result<Option<String>, KeychainError> {
    let mut value = String::new();
    for index in 0.. {
        match Entry::new(service, &chunk_key(key, index))?.get_password() {
            Ok(chunk) => value.push_str(&chunk),
            Err(keyring::Error::NoEntry) if index == 0 => return Ok(None),
            Err(keyring::Error::NoEntry) => break,
            Err(e) => {
                error!("Failed to read chunk {} of {}: {}", index, key, e);
                return Err(e.into());
            }
        }
    }
    Ok(Some(value))
}

/// Delete chunks of `key` from `first` up to the first missing one.
fn delete_chunks_from(service: &str, key: &str, first: usize) -> Result<(), KeychainError> {
    for index in first.. {
        match Entry::new(service, &chunk_key(key, index))?.delete_credential() {
            Ok(()) => {}
            Err(keyring::Error::NoEntry) => break,
            Err(e) => {
                error!("Failed to delete chunk {} of {}: {}", index, key, e);
                return Err(e.into());
            }
        }
    }
    Ok(())
}

/// Store authentication tokens securely in the OS keychain.
pub fn store_auth_tokens(
    access_token: &str,
    refresh_token: &str,
    expires_at: i64,
) -> Result<(), KeychainError> {
    debug!("Storing auth tokens in keychain");

    store_chunked(SERVICE_NAME, ACCESS_TOKEN_KEY, access_token)?;
    store_chunked(SERVICE_NAME, REFRESH_TOKEN_KEY, refresh_token)?;

    let expires_entry = Entry::new(SERVICE_NAME, EXPIRES_AT_KEY)?;
    expires_entry.set_password(&expires_at.to_string())?;

    info!("Auth tokens stored in keychain");
    Ok(())
}

/// Retrieve authentication tokens from the OS keychain.
/// Returns None if no tokens are stored.
pub fn get_auth_tokens() -> Result<Option<AuthTokens>, KeychainError> {
    debug!("Retrieving auth tokens from keychain");

    let Some(access_token) = get_chunked(SERVICE_NAME, ACCESS_TOKEN_KEY)? else {
        debug!("No access token found in keychain");
        return Ok(None);
    };

    let Some(refresh_token) = get_chunked(SERVICE_NAME, REFRESH_TOKEN_KEY)? else {
        debug!("No refresh token found in keychain");
        return Ok(None);
    };

    let expires_entry = Entry::new(SERVICE_NAME, EXPIRES_AT_KEY)?;
    let expires_at = match expires_entry.get_password() {
        Ok(val) => val
            .parse::<i64>()
            .map_err(|_| KeychainError::InvalidFormat)?,
        Err(keyring::Error::NoEntry) => {
            debug!("No expires_at found in keychain");
            return Ok(None);
        }
        Err(e) => return Err(KeychainError::from(e)),
    };

    debug!("Auth tokens retrieved from keychain");
    Ok(Some(AuthTokens {
        access_token,
        refresh_token,
        expires_at,
    }))
}

/// Clear all authentication tokens from the OS keychain.
pub fn clear_auth_tokens() -> Result<(), KeychainError> {
    debug!("Clearing auth tokens from keychain");

    // Try to delete each entry, but don't fail if it doesn't exist
    if let Err(e) = delete_chunks_from(SERVICE_NAME, ACCESS_TOKEN_KEY, 0) {
        error!("Failed to delete access token: {}", e);
    }

    if let Err(e) = delete_chunks_from(SERVICE_NAME, REFRESH_TOKEN_KEY, 0) {
        error!("Failed to delete refresh token: {}", e);
    }

    let expires_entry = Entry::new(SERVICE_NAME, EXPIRES_AT_KEY)?;
    if let Err(e) = expires_entry.delete_credential() {
        if !matches!(e, keyring::Error::NoEntry) {
            error!("Failed to delete expires_at: {}", e);
        }
    }

    info!("Auth tokens cleared from keychain");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_key_keeps_plain_key_for_first_chunk() {
        assert_eq!(chunk_key("access_token", 0), "access_token");
        assert_eq!(chunk_key("access_token", 1), "access_token.1");
        assert_eq!(chunk_key("access_token", 12), "access_token.12");
    }

    #[test]
    fn split_chunks_short_value_is_one_chunk() {
        assert_eq!(split_chunks("abc", 1000), vec!["abc"]);
    }

    #[test]
    fn split_chunks_empty_value_is_one_empty_chunk() {
        assert_eq!(split_chunks("", 1000), vec![""]);
    }

    #[test]
    fn split_chunks_exact_multiple() {
        assert_eq!(split_chunks("abcdef", 3), vec!["abc", "def"]);
    }

    #[test]
    fn split_chunks_long_token_round_trips_within_windows_limit() {
        // Length of a real Supabase access token from a Google sign-in (#257).
        let token: String = "x".repeat(1448);
        let chunks = split_chunks(&token, CHUNK_CHARS);
        assert_eq!(chunks.len(), 2);
        // Windows limit: 2560 bytes per credential, stored as UTF-16.
        assert!(chunks.iter().all(|c| c.encode_utf16().count() * 2 <= 2560));
        assert_eq!(chunks.concat(), token);
    }

    #[test]
    fn split_chunks_respects_multibyte_characters() {
        assert_eq!(split_chunks("żółw", 3), vec!["żół", "w"]);
    }

    // Real-keychain tests for the chunked storage. They use their own service name, so
    // they never touch the app's stored session. Run them with
    // `cargo test chunked_ -- --ignored`; a bare `--ignored` also runs
    // `test_store_and_retrieve_tokens`, which clears the app's real session
    // (CI runs it too, since a runner has no session).
    const TEST_SERVICE: &str = "app.homekaraoke.test";
    // Each test uses its own key, because tests run in parallel.
    const TEST_KEY: &str = "chunk_test";
    const LEGACY_TEST_KEY: &str = "chunk_test_legacy";

    fn chunk_exists(index: usize) -> bool {
        match Entry::new(TEST_SERVICE, &chunk_key(TEST_KEY, index)).unwrap().get_password() {
            Ok(_) => true,
            Err(keyring::Error::NoEntry) => false,
            Err(e) => panic!("Failed to read chunk {index}: {e}"),
        }
    }

    #[test]
    #[ignore]
    fn chunked_store_round_trips_shrinks_and_clears() {
        // Start clean in case an earlier failed run left entries behind.
        delete_chunks_from(TEST_SERVICE, TEST_KEY, 0).unwrap();
        let long: String = ('a'..='z').cycle().take(2500).collect();
        store_chunked(TEST_SERVICE, TEST_KEY, &long).unwrap();
        assert!(chunk_exists(2));
        assert_eq!(get_chunked(TEST_SERVICE, TEST_KEY).unwrap().as_deref(), Some(long.as_str()));

        // A shorter value deletes the leftover chunks.
        store_chunked(TEST_SERVICE, TEST_KEY, "short").unwrap();
        assert!(!chunk_exists(1) && !chunk_exists(2));
        assert_eq!(get_chunked(TEST_SERVICE, TEST_KEY).unwrap().as_deref(), Some("short"));

        // Clearing deletes every chunk.
        store_chunked(TEST_SERVICE, TEST_KEY, &long).unwrap();
        delete_chunks_from(TEST_SERVICE, TEST_KEY, 0).unwrap();
        assert!((0..3).all(|i| !chunk_exists(i)));
        assert_eq!(get_chunked(TEST_SERVICE, TEST_KEY).unwrap(), None);
    }

    #[test]
    #[ignore]
    fn chunked_read_accepts_a_token_stored_before_chunking() {
        delete_chunks_from(TEST_SERVICE, LEGACY_TEST_KEY, 0).unwrap();
        // Earlier versions stored the whole token in one entry. The value is longer than
        // CHUNK_CHARS but fits one Windows credential (1280 UTF-16 units), so the test
        // runs on every platform.
        let legacy: String = "x".repeat(1200);
        Entry::new(TEST_SERVICE, LEGACY_TEST_KEY).unwrap().set_password(&legacy).unwrap();
        assert_eq!(get_chunked(TEST_SERVICE, LEGACY_TEST_KEY).unwrap().as_deref(), Some(legacy.as_str()));
        delete_chunks_from(TEST_SERVICE, LEGACY_TEST_KEY, 0).unwrap();
    }

    // Note: These tests require access to the OS keychain and may prompt for permissions
    // They are marked as ignore by default to avoid CI issues

    #[test]
    #[ignore]
    fn test_store_and_retrieve_tokens() {
        let access = "test_access_token";
        let refresh = "test_refresh_token";
        let expires = 1234567890i64;

        // Store
        store_auth_tokens(access, refresh, expires).unwrap();

        // Retrieve
        let tokens = get_auth_tokens().unwrap().unwrap();
        assert_eq!(tokens.access_token, access);
        assert_eq!(tokens.refresh_token, refresh);
        assert_eq!(tokens.expires_at, expires);

        // Clean up
        clear_auth_tokens().unwrap();

        // Verify cleared
        assert!(get_auth_tokens().unwrap().is_none());
    }
}
