## Why

Issue #257: a Windows 11 user signs in with Google, the website reports success, and the app stays signed out, so hosting is unavailable. The code shows two independent causes, either of which is enough to break sign-in on Windows:

1. **The OAuth callback never reaches the running app.** Windows (and Linux) open a `homekaraoke://auth/callback` link by starting a new process with the URL as its argument. The app does not use `tauri-plugin-single-instance`, so that second process starts on its own. The running instance never sees the URL, and the new instance cannot accept it either: the pending OAuth `state` it is checked against lives in the first instance's `sessionStorage`.
2. **The access token does not fit in Windows Credential Manager.** `keyring` 3.6 stores a password as UTF-16 in a credential blob capped at 2560 bytes (`CRED_MAX_CREDENTIAL_BLOB_SIZE`), so one entry holds at most 1280 characters. A Supabase access token from a Google sign-in carries the user's metadata; the one stored on the developer's Mac is 1448 characters. `set_password` fails with `TooLong`, and the app shows "Sign in failed: unable to complete authentication".

Neither cause applies to macOS, which delivers deep links to the running app and whose Keychain has no such size limit. Windows runtime behaviour is derived from the code of the plugins, not reproduced on a Windows machine.

## What Changes

- Register `tauri-plugin-single-instance` with its `deep-link` feature as the first plugin on Windows and Linux. A second launch hands its arguments to the running instance, which fires the existing `on_open_url` handler and focuses the main window; the second process exits.
- Store the access and refresh tokens in the keychain in chunks of at most 1000 characters. Chunk 0 keeps the existing account name (`access_token`), further chunks use `access_token.1`, `access_token.2`, and so on. Writing deletes chunks left over from a longer previous token; clearing deletes all chunks. Tokens stored by earlier versions read back unchanged as a single chunk.

## Capabilities

### New Capabilities
- `desktop-sign-in`: delivery of the OAuth callback to the running app and persistence of the session tokens in the OS credential store.

### Modified Capabilities
<!-- None. -->

## Impact

- `src-tauri/Cargo.toml`: new dependency `tauri-plugin-single-instance` (Windows and Linux only). It resolves to 2.5.3, the last release compatible with the `=2.6.1` pin on `tauri-plugin-deep-link`.
- `src-tauri/src/lib.rs`: plugin registration.
- `src-tauri/src/keychain.rs`: chunked storage.
- Behaviour change on Windows and Linux: starting the app while it is already running focuses the existing window instead of opening a second instance.
- Out of scope: the Linux keyring backend (#240) and error reporting from keychain operations (#243).
