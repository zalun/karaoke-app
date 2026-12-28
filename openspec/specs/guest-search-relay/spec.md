# guest-search-relay Specification

## Purpose

Defines how the app, while it hosts a session, answers the song searches of that session's guests over a private Supabase Realtime channel with the configured search method: the request and response contract, the limits on searches, and when the app joins and leaves the channel.

## Requirements

### Requirement: The app answers guests' song searches while it hosts a session

While a hosted session is active in the app, the app SHALL be joined to the private Supabase Realtime channel `session-search-<hosted session id>` as the signed-in host and SHALL track presence `{ role: "host", protocol: 1 }` on it. For each broadcast event `search_request` with payload `{ requestId, guestId, query, maxResults? }` the app SHALL run the search with the configured search method and SHALL broadcast one event `search_response` with `{ requestId, results }` or `{ requestId, error: { code, message, retryAfter? } }`. The app SHALL search the query trimmed and otherwise unchanged. A request without a usable `requestId` gets no answer.

#### Scenario: Search with a configured method
- **WHEN** a guest sends `search_request` and the app has a usable search method
- **THEN** the app answers `search_response` with the same `requestId` and `results`, each `{ youtube_id, title, artist, duration_seconds, thumbnail_url }`

#### Scenario: No usable search method
- **WHEN** a guest sends `search_request` and the search method is "none"
- **THEN** the app answers at once with error code `NO_SEARCH_METHOD` and runs no search

#### Scenario: The search fails
- **WHEN** the search fails
- **THEN** the app answers with error code `SEARCH_FAILED`; the message does not carry the internal error text

#### Scenario: The search does not finish
- **WHEN** the search, or the read of the search method before it, has not finished after 20 seconds
- **THEN** the app answers with error code `SEARCH_FAILED` and no longer counts the search as running

#### Scenario: Invalid request
- **WHEN** the query is empty or longer than 200 characters, or `guestId` is missing
- **THEN** the app answers with error code `INVALID_REQUEST` and runs no search

#### Scenario: Result fields the search does not return
- **WHEN** a result has no duration or no thumbnail
- **THEN** `duration_seconds` is 0 and `thumbnail_url` is the video's standard YouTube thumbnail address

### Requirement: Guest searches are limited

The app SHALL answer with error code `RATE_LIMITED` and `retryAfter` (whole seconds, at least 1), without running a search, when the guest named in the request has had 10 searches in the last 60 seconds, when the session has had 60 searches in the last 60 seconds, or when 4 relayed searches are already running. A search SHALL return at most 10 results; `maxResults` may only lower that number.

#### Scenario: One guest searches too often
- **WHEN** a guest sends an 11th request within 60 seconds
- **THEN** the app answers `RATE_LIMITED` with `retryAfter`, and another guest's request is still answered

#### Scenario: Results cap
- **WHEN** a request asks for 50 results
- **THEN** the app searches for 10

### Requirement: The search channel follows the hosted session

The app SHALL join the channel when hosting starts and when a hosted session is restored, and SHALL leave it when the host stops hosting, when the session ends or expires, and when the user signs out. After a sign-out or a lost sign-in the app SHALL leave the channel, and SHALL join it again when the host is signed in again. It SHALL pass the refreshed access token to the Realtime connection after each token refresh. A refused or failed join SHALL NOT affect hosting; the app logs it and the Realtime client retries. An answer for a session that is no longer the hosted one SHALL NOT be sent. The app SHALL log each relayed search without tokens.

#### Scenario: Hosting stops
- **WHEN** the host stops hosting or the session expires
- **THEN** the app leaves the channel and answers no more requests

#### Scenario: The website has no policy for the channel yet
- **WHEN** the join is refused
- **THEN** hosting works as before and the app logs the refusal
