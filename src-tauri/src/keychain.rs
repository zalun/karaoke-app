//! Secure token storage using the operating system's keychain/credential manager.
//!
//! On macOS: Uses Keychain (`apple-native` feature)
//! On Windows: Uses Credential Manager (`windows-native` feature)
//! On Linux: No backend is compiled in. `Cargo.toml` sets `default-features = false`
//! and adds no Linux store feature, so `keyring` falls back to its mock store, which
//! its own docs describe as non-persistent. Read from the manifest, not yet confirmed
//! on a Linux build. See issue #240.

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
/// single entry fits 1280 characters. A Supabase access token from a Google sign-in is
/// longer than that (#257), so tokens are split across several entries.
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
fn store_chunked(key: &str, value: &str) -> Result<(), KeychainError> {
    let chunks = split_chunks(value, CHUNK_CHARS);
    for (index, chunk) in chunks.iter().enumerate() {
        Entry::new(SERVICE_NAME, &chunk_key(key, index))?.set_password(chunk)?;
    }
    delete_chunks_from(key, chunks.len())
}

/// Read a value stored by `store_chunked`. Returns None when chunk 0 is missing.
fn get_chunked(key: &str) -> Result<Option<String>, KeychainError> {
    let mut value = String::new();
    for index in 0.. {
        match Entry::new(SERVICE_NAME, &chunk_key(key, index))?.get_password() {
            Ok(chunk) => value.push_str(&chunk),
            Err(keyring::Error::NoEntry) if index == 0 => return Ok(None),
            Err(keyring::Error::NoEntry) => break,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(Some(value))
}

/// Delete chunks of `key` from `first` up to the first missing one.
fn delete_chunks_from(key: &str, first: usize) -> Result<(), KeychainError> {
    for index in first.. {
        match Entry::new(SERVICE_NAME, &chunk_key(key, index))?.delete_credential() {
            Ok(()) => {}
            Err(keyring::Error::NoEntry) => break,
            Err(e) => return Err(e.into()),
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

    store_chunked(ACCESS_TOKEN_KEY, access_token)?;
    store_chunked(REFRESH_TOKEN_KEY, refresh_token)?;

    let expires_entry = Entry::new(SERVICE_NAME, EXPIRES_AT_KEY)?;
    expires_entry.set_password(&expires_at.to_string())?;

    info!("Auth tokens stored in keychain");
    Ok(())
}

/// Retrieve authentication tokens from the OS keychain.
/// Returns None if no tokens are stored.
pub fn get_auth_tokens() -> Result<Option<AuthTokens>, KeychainError> {
    debug!("Retrieving auth tokens from keychain");

    let Some(access_token) = get_chunked(ACCESS_TOKEN_KEY)? else {
        debug!("No access token found in keychain");
        return Ok(None);
    };

    let Some(refresh_token) = get_chunked(REFRESH_TOKEN_KEY)? else {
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
    if let Err(e) = delete_chunks_from(ACCESS_TOKEN_KEY, 0) {
        error!("Failed to delete access token: {}", e);
    }

    if let Err(e) = delete_chunks_from(REFRESH_TOKEN_KEY, 0) {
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
