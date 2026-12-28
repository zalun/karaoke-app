# Guest search relay (issue 278)

## Why

Guests of a hosted session search for songs on the website with a shared server key that has a small quota, so a guest may search once every few minutes. The host's app can already search with the method configured in Settings.

## What changes

While the app hosts a session it joins a private Supabase Realtime channel of that session, answers the guests' search requests with the configured search method, and shows on the channel that it listens.

- `src/services/guestSearch.ts`: the request handler (validation, limits, search, result mapping). No Realtime in it; its dependencies are injected.
- `src/services/guestSearchChannel.ts`: one Realtime client and one channel; `start(sessionId)` / `stop()`.
- `src/stores/sessionStore.ts`: start when hosting starts or is restored; stop when hosting stops, the session ends or expires, or the user signs out.

## Contract (protocol 1)

- Topic `session-search-<hosted session id>`, private, broadcast with `self: false`.
- Guest sends event `search_request`: `{ requestId, guestId, query, maxResults? }`.
- App sends event `search_response`: `{ requestId, results }` or `{ requestId, error: { code, message, retryAfter? } }`.
- Result: `{ youtube_id, title, artist, duration_seconds, thumbnail_url }` (the website's `YouTubeSearchResult`).
- Error codes: `INVALID_REQUEST`, `NO_SEARCH_METHOD`, `RATE_LIMITED`, `SEARCH_FAILED`.
- Presence: the app tracks `{ role: "host", protocol: 1 }`.

## Limits

10 searches per guest per minute, 60 per session per minute, 4 searches running at once, 10 results per search, 200 characters per query.

## Out of scope

- The website side and the channel policy (zalun/karaoke-website#110).
- A setting to turn the relay off.
- A listener in Rust.
