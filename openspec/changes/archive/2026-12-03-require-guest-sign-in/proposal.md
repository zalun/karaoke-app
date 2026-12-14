# Proposal

Issue: [zalun/karaoke-website#62](https://github.com/zalun/karaoke-website/issues/62)

## Why

Since zalun/karaoke-website#54 anyone with the session code can join a hosted session without an account. The website now lets a host turn that off per session ("Guests must sign in", `host_sessions.guests_must_sign_in`). The host needs a way to set it from the desktop app.

## What Changes

- The "Session Hosted" dialog (`HostSessionModal`) gets a "Guests must sign in" switch, off for a new session.
- Turning it on or off sends `PATCH /api/session/{id}` with `guests_must_sign_in`. The switch shows the value the server returned; it is disabled while the request runs (tracked in the store, so reopening the dialog does not allow a second request), and a failure keeps the old value and shows an error notification.
- `hostedSessionService` reads `guests_must_sign_in` from the create and get responses (missing = off), so a restored session shows the setting the server has. The stats poll does not read it; a change made outside the app shows after the session is restored. An expired sign-in shows "Your sign-in has expired. Sign in again to change this setting."

Not in this change: remembering the choice for the next session, and setting it before the session is created (hosting starts with one click and has no dialog before the session exists).

## Capabilities

### Modified Capabilities

- `hosted-session-requests`: new requirement "Host can require guests to sign in".

## Impact

- `src/services/hostedSession.ts`, `src/stores/sessionStore.ts`, `src/components/session/HostSessionModal.tsx`, with unit tests.
- Depends on the website change being deployed. Against an older website the PATCH is refused (400): the switch stays off and the host sees "The website does not support this setting yet."; nothing else changes.
