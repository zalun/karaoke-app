/**
 * Answers the song searches that guests of a hosted session relay through the app.
 * The transport lives in guestSearchChannel.ts; the search functions and the
 * clock are injected.
 */

import { createLogger } from "./logger";
import type { SearchMethod } from "./youtube";
import type { SearchResult } from "../types";

const log = createLogger("GuestSearch");

export const GUEST_SEARCH_PROTOCOL = 1;
export const GUEST_SEARCH_REQUEST_EVENT = "search_request";
export const GUEST_SEARCH_RESPONSE_EVENT = "search_response";

export const GUEST_SEARCH_WINDOW_MS = 60 * 1000;
export const GUEST_SEARCH_PER_GUEST_LIMIT = 10;
export const GUEST_SEARCH_PER_SESSION_LIMIT = 60;
export const GUEST_SEARCH_MAX_CONCURRENT = 4;
export const GUEST_SEARCH_MAX_RESULTS = 10;
export const GUEST_SEARCH_MAX_QUERY_LENGTH = 200;
export const GUEST_SEARCH_MAX_ID_LENGTH = 64;
export const GUEST_SEARCH_TIMEOUT_MS = 20 * 1000;

export function guestSearchTopic(hostedSessionId: string): string {
  return `session-search-${hostedSessionId}`;
}

export interface GuestSearchResult {
  youtube_id: string;
  title: string;
  artist: string;
  duration_seconds: number;
  thumbnail_url: string;
}

export type GuestSearchErrorCode =
  | "INVALID_REQUEST"
  | "NO_SEARCH_METHOD"
  | "RATE_LIMITED"
  | "SEARCH_FAILED";

export type GuestSearchError =
  | { code: "RATE_LIMITED"; message: string; retryAfter: number }
  | { code: Exclude<GuestSearchErrorCode, "RATE_LIMITED">; message: string; retryAfter?: never };

export type GuestSearchResponse =
  | { requestId: string; results: GuestSearchResult[]; error?: never }
  | { requestId: string; error: GuestSearchError; results?: never };

export interface GuestSearchDeps {
  getSearchMethod(): Promise<SearchMethod>;
  search(query: string, maxResults: number): Promise<SearchResult[]>;
  apiSearch(query: string, maxResults: number): Promise<SearchResult[]>;
  now?: () => number;
}

const ERROR_MESSAGES: Record<GuestSearchErrorCode, string> = {
  INVALID_REQUEST: "Invalid search request",
  NO_SEARCH_METHOD: "The host has no search method configured",
  RATE_LIMITED: "Too many searches, try again shortly",
  SEARCH_FAILED: "Search failed",
};

/** The message of an error for a log line: the logger writes an Error object as {}. */
export function describeError(error: unknown): string {
  // Some Tauri commands reject with plain objects such as { type, message }
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= GUEST_SEARCH_MAX_ID_LENGTH;
}

function toGuestResult(result: SearchResult): GuestSearchResult {
  return {
    youtube_id: result.id,
    title: result.title,
    // Same cleanup as the website does for its own results
    artist: (result.channel ?? "")
      .trim()
      .replace(/ - Topic$/i, "")
      .replace(/VEVO$/i, "")
      .trim(),
    duration_seconds: Math.round(result.duration ?? 0),
    thumbnail_url: result.thumbnail || `https://i.ytimg.com/vi/${result.id}/mqdefault.jpg`,
  };
}

/** One handler per hosted session: the limits live in it. */
export function createGuestSearchHandler(deps: GuestSearchDeps): {
  handle(payload: unknown): Promise<GuestSearchResponse | null>;
} {
  const now = deps.now ?? Date.now;
  const inFlight = new Set<string>();
  // Timestamps of accepted searches, oldest first
  const guestSearches = new Map<string, number[]>();
  let sessionSearches: number[] = [];
  let running = 0;
  let methodRead: Promise<SearchMethod> | null = null;
  let warnedUnanswerable = false;
  let warnedNoMethod = false;

  /** Rejects when the work has not settled in time, so nothing waits on it forever. */
  async function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${what} timed out after ${GUEST_SEARCH_TIMEOUT_MS} ms`)),
        GUEST_SEARCH_TIMEOUT_MS
      );
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Requests that arrive together share one read. */
  function readMethod(): Promise<SearchMethod> {
    methodRead ??= withTimeout(deps.getSearchMethod(), "Reading the search method").finally(() => {
      methodRead = null;
    });
    return methodRead;
  }

  /**
   * Seconds to wait under the guest, session and concurrency limits, or null when
   * a search may start now. Prunes the expired entries.
   */
  function waitFor(guestId: string): number | null {
    const time = now();
    const recent = (times: number[]) => times.filter((t) => time - t < GUEST_SEARCH_WINDOW_MS);
    sessionSearches = recent(sessionSearches);
    for (const [id, times] of guestSearches) {
      const kept = recent(times);
      if (kept.length > 0) {
        guestSearches.set(id, kept);
      } else {
        guestSearches.delete(id);
      }
    }

    const own = guestSearches.get(guestId) ?? [];
    const waits: number[] = [];
    if (own.length >= GUEST_SEARCH_PER_GUEST_LIMIT) {
      waits.push(own[0] + GUEST_SEARCH_WINDOW_MS - time);
    }
    if (sessionSearches.length >= GUEST_SEARCH_PER_SESSION_LIMIT) {
      waits.push(sessionSearches[0] + GUEST_SEARCH_WINDOW_MS - time);
    }
    if (running >= GUEST_SEARCH_MAX_CONCURRENT) {
      waits.push(1000);
    }
    if (waits.length === 0) return null;
    return Math.max(1, Math.ceil(Math.max(...waits) / 1000));
  }

  function record(guestId: string): void {
    const time = now();
    guestSearches.set(guestId, [...(guestSearches.get(guestId) ?? []), time]);
    sessionSearches.push(time);
  }

  /** Counts as running from the call itself, before the first await. */
  async function runSearch(
    method: SearchMethod,
    query: string,
    limit: number
  ): Promise<GuestSearchResult[]> {
    running++;
    try {
      // A search that never settles must not keep its slot
      const found = await withTimeout(
        method === "api" ? deps.apiSearch(query, limit) : deps.search(query, limit),
        "Search"
      );
      return found
        .filter((result) => result.id)
        .slice(0, limit)
        .map(toGuestResult);
    } finally {
      running--;
    }
  }

  function failure(
    requestId: string,
    code: Exclude<GuestSearchErrorCode, "RATE_LIMITED">
  ): GuestSearchResponse {
    return { requestId, error: { code, message: ERROR_MESSAGES[code] } };
  }

  function rateLimited(requestId: string, retryAfter: number): GuestSearchResponse {
    const code = "RATE_LIMITED";
    return { requestId, error: { code, message: ERROR_MESSAGES[code], retryAfter } };
  }

  async function answer(
    requestId: string,
    request: Record<string, unknown>
  ): Promise<GuestSearchResponse> {
    const { guestId, query, maxResults } = request;
    const trimmed = typeof query === "string" ? query.trim() : "";
    if (!isId(guestId) || !trimmed || trimmed.length > GUEST_SEARCH_MAX_QUERY_LENGTH) {
      log.debug("Refused an invalid search request");
      return failure(requestId, "INVALID_REQUEST");
    }

    const limit =
      typeof maxResults === "number" && Number.isInteger(maxResults)
        ? Math.min(GUEST_SEARCH_MAX_RESULTS, Math.max(1, maxResults))
        : GUEST_SEARCH_MAX_RESULTS;

    const startedAt = now();
    let method: SearchMethod | "unknown" = "unknown";
    // The guest id comes from the network: quote it so it cannot forge log lines
    const describe = (outcome: string) =>
      `Search guest=${JSON.stringify(guestId)} queryLength=${trimmed.length} method=${method} ${outcome} ms=${now() - startedAt}`;

    const refuse = (retryAfter: number) => {
      log.debug(describe("error=RATE_LIMITED"));
      return rateLimited(requestId, retryAfter);
    };

    try {
      // Reading the method is not free, so a request over a limit stops before it
      const earlyWait = waitFor(guestId);
      if (earlyWait !== null) return refuse(earlyWait);

      method = await readMethod();
      if (method === "none") {
        // Not counted against the limits, so only the first one is logged above debug
        if (warnedNoMethod) {
          log.debug(describe("error=NO_SEARCH_METHOD"));
        } else {
          warnedNoMethod = true;
          log.warn(describe("error=NO_SEARCH_METHOD"));
        }
        return failure(requestId, "NO_SEARCH_METHOD");
      }
      // A later loss of the method is worth a warning again
      warnedNoMethod = false;

      // Checked again and recorded with no await between: others ran meanwhile
      const retryAfter = waitFor(guestId);
      if (retryAfter !== null) return refuse(retryAfter);
      record(guestId);
      const results = await runSearch(method, trimmed, limit);
      log.info(describe(`results=${results.length}`));
      return { requestId, results };
    } catch (error) {
      log.error(`${describe("error=SEARCH_FAILED")}: ${describeError(error)}`);
      return failure(requestId, "SEARCH_FAILED");
    }
  }

  /** Warns once: the payloads come from the network and could flood the log. */
  function drop(): null {
    if (!warnedUnanswerable) {
      warnedUnanswerable = true;
      log.warn("Dropped a search request that cannot be answered (no usable requestId)");
    } else {
      log.debug("Dropped another search request that cannot be answered");
    }
    return null;
  }

  return {
    async handle(payload: unknown): Promise<GuestSearchResponse | null> {
      if (typeof payload !== "object" || payload === null) {
        return drop();
      }
      const request = payload as Record<string, unknown>;
      const { requestId } = request;
      if (!isId(requestId)) {
        return drop();
      }
      // Delivered again while it runs: the first one answers
      if (inFlight.has(requestId)) {
        return null;
      }

      inFlight.add(requestId);
      try {
        return await answer(requestId, request);
      } finally {
        inFlight.delete(requestId);
      }
    },
  };
}
