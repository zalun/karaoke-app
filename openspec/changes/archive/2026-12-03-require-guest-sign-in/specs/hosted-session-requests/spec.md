# Spec Delta

## ADDED Requirements

### Requirement: Host can require guests to sign in

The "Session Hosted" dialog SHALL show a "Guests must sign in" switch for the hosted session. It SHALL show the value the website has for the session (`guests_must_sign_in`; a missing value is off). Changing it SHALL send `PATCH /api/session/{id}` with `guests_must_sign_in` and SHALL show the value the website returned.

#### Scenario: New session
- **WHEN** the host starts hosting
- **THEN** the switch is off

#### Scenario: Host turns it on
- **WHEN** the host turns the switch on
- **THEN** the app sends `{ "guests_must_sign_in": true }` to `PATCH /api/session/{id}`, the switch is disabled until the answer arrives, and then shows on

#### Scenario: The request fails
- **WHEN** the request fails (network error, server error)
- **THEN** the switch keeps its previous value and the host sees "Could not change the sign-in setting. Try again."

#### Scenario: Website without the setting
- **WHEN** the website answers 400 because it predates the setting
- **THEN** the switch keeps its previous value and the host sees "The website does not support this setting yet."

#### Scenario: Restored session
- **WHEN** the app restarts and restores a hosted session that requires sign-in
- **THEN** the switch shows on
