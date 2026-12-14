# Spec Delta

## ADDED Requirements

### Requirement: Host can require guests to sign in

The "Session Hosted" dialog SHALL show a "Guests must sign in" switch for the hosted session. It SHALL show the value the website reported when the session was created or restored (`guests_must_sign_in`; a missing value is off). Changing it SHALL send `PATCH /api/session/{id}` with `guests_must_sign_in` and SHALL show the value the website returned; an answer without the value counts as a failure. The stats poll does not read the setting, so a change made outside the app shows only after the session is restored.

#### Scenario: New session
- **WHEN** the host starts hosting
- **THEN** the switch is off

#### Scenario: Host turns it on
- **WHEN** the host turns the switch on
- **THEN** the app sends `{ "guests_must_sign_in": true }` to `PATCH /api/session/{id}`, the switch is disabled until the answer arrives, and then shows on

#### Scenario: The request fails
- **WHEN** the request fails (network error, server error)
- **THEN** the switch keeps its previous value and the host sees "Could not change the sign-in setting. Try again."

#### Scenario: Sign-in expired
- **WHEN** the host's sign-in has expired and cannot be refreshed, or the website answers 401
- **THEN** the switch keeps its previous value and the host sees "Your sign-in has expired. Sign in again to change this setting."

#### Scenario: Website without the setting
- **WHEN** the website answers 400 (the app sends only this one field, so a 400 means the website predates the setting)
- **THEN** the switch keeps its previous value and the host sees "The website does not support this setting yet."

#### Scenario: Restored session
- **WHEN** the app restarts and restores a hosted session that requires sign-in
- **THEN** the switch shows on
