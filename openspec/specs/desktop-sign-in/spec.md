# desktop-sign-in Specification

## Purpose

Delivery of the OAuth sign-in callback to the running desktop app and persistence of the session tokens in the OS credential store, including Windows Credential Manager's per-credential size limit (#257).

## Requirements

### Requirement: OAuth callback reaches the running instance

On Windows and Linux, when the operating system opens a `homekaraoke://auth/callback` URL while the app is running, the app SHALL deliver the URL to the running instance's deep-link handler and SHALL NOT keep a second instance running.

#### Scenario: Sign-in callback while the app is open
- **WHEN** the user finishes signing in on the website and the browser opens `homekaraoke://auth/callback?...`
- **THEN** the running instance receives the callback, validates its `state`, and signs the user in
- **AND** the process started for the link exits

#### Scenario: Launching the app a second time
- **WHEN** the user starts the app while it is already running
- **THEN** the existing main window is restored and focused, and no second instance stays open

### Requirement: Session tokens of any length are stored

The app SHALL store the access and refresh tokens in the OS credential store regardless of their length, splitting each into entries of at most 1000 characters, and SHALL read back the exact token it stored.

#### Scenario: Access token longer than one Windows credential
- **WHEN** the app stores a 1448-character access token
- **THEN** it writes two entries, `access_token` and `access_token.1`, each within the 2560-byte UTF-16 limit of Windows Credential Manager
- **AND** reading the tokens returns the original 1448-character value

#### Scenario: Shorter token replaces a longer one
- **WHEN** a token stored in two chunks is replaced by a token that fits in one
- **THEN** the leftover `access_token.1` entry is deleted, and reading returns only the new token

#### Scenario: Token stored by an earlier version
- **WHEN** the keychain holds a token in the single `access_token` entry written before chunking existed
- **THEN** the app reads it back unchanged

#### Scenario: Store fails partway
- **WHEN** writing any chunk of a token, or deleting a leftover chunk, fails
- **THEN** the app deletes every chunk of that token and returns the error, so a later read finds no token instead of a mix of old and new chunks

#### Scenario: Sign-out
- **WHEN** the user signs out
- **THEN** every chunk of both tokens is deleted
