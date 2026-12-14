# Tasks

- [x] 1.1 `hostedSessionService`: `guestsMustSignIn` on `HostedSession` (from `guests_must_sign_in`, missing = off) and `setGuestsMustSignIn()` (PATCH); tests in `hostedSession.test.ts`
- [x] 1.2 `sessionStore.setGuestsMustSignIn()`: refreshes an expired token, stores the value the server returned for the same hosted session only, rethrows on failure; the stats poll keeps the value; tests in `sessionStore.test.ts`
- [x] 1.3 `HostSessionModal`: the switch, disabled while saving, error notification on failure; tests in `HostSessionModal.test.tsx`
- [x] 1.4 `just check` and `just test` pass
