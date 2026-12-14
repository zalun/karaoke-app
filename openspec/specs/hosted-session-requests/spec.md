# hosted-session-requests Specification

## Purpose
Defines how guest song requests received via the hosted-session API are routed to the local queue — covering the default auto-accept flow, the opt-out manual-approval flow (preserving the approval modal from #211), and the host-visible reminder UI shown only when the host has opted out of the default.

## Requirements

### Requirement: Auto-accept is the default for incoming guest song requests

The system SHALL expose an app-wide boolean setting `auto_accept_guest_requests`, **default `true`**, configurable from the **Queue** tab of `SettingsDialog`. When `true` (default), incoming pending guest song requests SHALL be added to the queue automatically without host approval.

#### Scenario: Toggle is visible and persistent in settings
- **WHEN** the host opens `SettingsDialog` and selects the Queue tab
- **THEN** the system SHALL display a toggle labelled "Auto-accept guest requests", on by default, with helper copy explaining that turning it off restores manual approval
- **AND** changes to the toggle SHALL persist across app restarts via the existing settings store

#### Scenario: Auto-accept routes new request directly to the queue
- **WHEN** the hosted-session polling cycle detects a new pending request
- **AND** the `auto_accept_guest_requests` setting is `true`
- **THEN** the system SHALL invoke `addRequestToQueueWithSinger` for that request, adding the song to the queue and auto-assigning the singer
- **AND** the request SHALL NOT appear in the approval modal

#### Scenario: Auto-accept emits a passive toast per accepted request
- **WHEN** a request is auto-accepted
- **THEN** the system SHALL emit one notification containing the guest's name and the song title (e.g. `"<guest_name> added <song> to the queue"`)
- **AND** the notification SHALL NOT include an action button

### Requirement: Host can opt out into manual approval

When the host toggles `auto_accept_guest_requests` to `false`, incoming guest song requests SHALL be held for manual approval (preserving the flow from #211) and the host SHALL get a visible reminder that the non-default mode is active.

#### Scenario: New pending requests arrive while auto-accept is off
- **WHEN** the hosted-session polling cycle detects one or more new pending requests
- **AND** the `auto_accept_guest_requests` setting is `false`
- **THEN** the system SHALL display a notification reporting the new request count with a "View" action
- **AND** the requests SHALL remain in `pending` status until the host approves or rejects them

#### Scenario: Host approves a pending request via the modal
- **WHEN** the host clicks "Approve" on a pending request in the approval modal
- **THEN** the system SHALL add the song to the queue via `addRequestToQueueWithSinger`, preserving singer auto-assignment

#### Scenario: Manual-approval reminder badge is visible while hosting
- **WHEN** a hosted session is active and `auto_accept_guest_requests` is `false`
- **THEN** `HostSessionModal` SHALL display a `Manual approval: ON` badge near the join code
- **AND** when the setting is `true` (default), the badge SHALL NOT be rendered

#### Scenario: Re-enabling auto-accept resumes auto-routing on the next poll
- **WHEN** the host toggles `auto_accept_guest_requests` from `false` to `true` while a session is active
- **THEN** subsequent pending requests SHALL be auto-routed to the queue per the default behaviour
- **AND** any pending requests still in the approval modal at toggle time SHALL remain pending until the next poll picks them up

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
