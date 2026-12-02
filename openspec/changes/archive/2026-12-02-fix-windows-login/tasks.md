## 1. Deep-link delivery

- [x] 1.1 Add `tauri-plugin-single-instance` with the `deep-link` feature for Windows and Linux
- [x] 1.2 Register it as the first plugin; focus the main window on a second launch

## 2. Token storage

- [x] 2.1 Split access and refresh tokens into keychain chunks of at most 1000 characters
- [x] 2.2 Delete leftover chunks on write and all chunks on clear
- [x] 2.3 Unit tests for chunk naming and splitting
- [x] 2.4 Wipe all chunks of a token when its store fails partway
- [x] 2.5 Real-keychain tests (ignored by default) for multi-chunk storage, shrinking, clearing and legacy tokens

## 3. Verification

- [x] 3.1 `just check` and `just test` pass
- [ ] 3.2 macOS: sign in, restart the app, still signed in (exercises the two-chunk path)
- [x] 3.3 Windows CI (`windows-keychain.yml`): unit tests and chunk tests against Credential Manager pass
- [ ] 3.4 Windows: sign in from an installer build (needs a Windows machine or the reporter)
