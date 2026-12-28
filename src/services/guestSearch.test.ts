import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("./logger", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn,
    error: vi.fn(),
  }),
}));

import {
  createGuestSearchHandler,
  guestSearchTopic,
  GUEST_SEARCH_TIMEOUT_MS,
} from "./guestSearch";
import type { SearchMethod } from "./youtube";
import type { SearchResult } from "../types";

const video = (id: string, extra: Partial<SearchResult> = {}): SearchResult => ({
  id,
  title: `Song ${id}`,
  channel: "Some Channel",
  duration: 200,
  thumbnail: `https://example.com/${id}.jpg`,
  ...extra,
});

let time: number;
const search = vi.fn<(query: string, maxResults: number) => Promise<SearchResult[]>>();
const apiSearch = vi.fn<(query: string, maxResults: number) => Promise<SearchResult[]>>();
const getSearchMethod = vi.fn<() => Promise<SearchMethod>>();

const makeHandler = () =>
  createGuestSearchHandler({ getSearchMethod, search, apiSearch, now: () => time });

let requests = 0;
const request = (extra: Record<string, unknown> = {}) => ({
  requestId: `request-${++requests}`,
  guestId: "guest-1",
  query: "bohemian rhapsody",
  ...extra,
});

const rateLimited = (retryAfter: number) => ({
  error: { code: "RATE_LIMITED", retryAfter },
});

/** Makes the API search wait until the returned functions are called. */
function holdSearches(): (() => void)[] {
  const finish: (() => void)[] = [];
  apiSearch.mockImplementation(() => new Promise((resolve) => finish.push(() => resolve([]))));
  return finish;
}

beforeEach(() => {
  vi.resetAllMocks();
  time = 1_000_000;
  getSearchMethod.mockResolvedValue("api");
  apiSearch.mockResolvedValue([video("a")]);
  search.mockResolvedValue([video("b")]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("guestSearchTopic", () => {
  it("names the channel of the hosted session", () => {
    expect(guestSearchTopic("abc")).toBe("session-search-abc");
  });
});

describe("guest search handler", () => {
  it("answers with the results of the API search", async () => {
    const response = await makeHandler().handle(request({ requestId: "r1", query: "  abba  " }));

    expect(apiSearch).toHaveBeenCalledExactlyOnceWith("abba", 10);
    expect(search).not.toHaveBeenCalled();
    expect(response).toEqual({
      requestId: "r1",
      results: [
        {
          youtube_id: "a",
          title: "Song a",
          artist: "Some Channel",
          duration_seconds: 200,
          thumbnail_url: "https://example.com/a.jpg",
        },
      ],
    });
  });

  it("uses the other configured search method", async () => {
    getSearchMethod.mockResolvedValue("ytdlp");

    const response = await makeHandler().handle(request());

    expect(search).toHaveBeenCalledExactlyOnceWith("bohemian rhapsody", 10);
    expect(apiSearch).not.toHaveBeenCalled();
    expect(response).toMatchObject({ results: [{ youtube_id: "b" }] });
  });

  it("fills in missing fields, rounds the duration and skips results without an id", async () => {
    apiSearch.mockResolvedValue([
      video("a", { duration: null, thumbnail: null }),
      video("b", { duration: 61.6 }),
      video(""),
    ]);

    const response = await makeHandler().handle(request());

    expect(response).toMatchObject({
      results: [
        {
          youtube_id: "a",
          duration_seconds: 0,
          thumbnail_url: "https://i.ytimg.com/vi/a/mqdefault.jpg",
        },
        { youtube_id: "b", duration_seconds: 62 },
      ],
    });
    expect(response).toHaveProperty("results.length", 2);
  });

  it.each([
    ["Queen - Topic", "Queen"],
    ["QueenVEVO", "Queen"],
    [" Queen vevo ", "Queen"],
    ["The Topic", "The Topic"],
  ])("cleans the artist %j", async (channel, artist) => {
    apiSearch.mockResolvedValue([video("a", { channel })]);

    const response = await makeHandler().handle(request());

    expect(response).toMatchObject({ results: [{ artist }] });
  });

  it.each([
    [undefined, 10],
    [50, 10],
    [3, 3],
    [0, 1],
    [2.5, 10],
    ["3", 10],
  ])("asks for at most 10 results (maxResults %j)", async (maxResults, expected) => {
    apiSearch.mockResolvedValue(Array.from({ length: 20 }, (_, i) => video(`v${i}`)));

    const response = await makeHandler().handle(request({ maxResults }));

    expect(apiSearch).toHaveBeenCalledWith("bohemian rhapsody", expected);
    expect(response).toHaveProperty("results.length", expected);
  });

  it.each([
    ["the search", () => apiSearch.mockRejectedValue(new Error("secret internal text"))],
    ["reading the method", () => getSearchMethod.mockRejectedValue(new Error("secret internal text"))],
  ])("hides the internal error when %s fails", async (_name, fail) => {
    fail();

    const response = await makeHandler().handle(request({ requestId: "r1" }));

    expect(response).toEqual({
      requestId: "r1",
      error: { code: "SEARCH_FAILED", message: "Search failed" },
    });
  });

  it("says at once when no search method is configured, without counting it", async () => {
    const handler = makeHandler();
    getSearchMethod.mockResolvedValue("none");
    for (let i = 0; i < 15; i++) {
      expect(await handler.handle(request())).toMatchObject({ error: { code: "NO_SEARCH_METHOD" } });
    }
    expect(search).not.toHaveBeenCalled();
    expect(apiSearch).not.toHaveBeenCalled();
    // Uncounted, so only the first is logged above debug
    expect(warn).toHaveBeenCalledTimes(1);

    getSearchMethod.mockResolvedValue("api");
    expect(await handler.handle(request())).toHaveProperty("results");
  });

  it("limits one guest to 10 searches a minute", async () => {
    const handler = makeHandler();
    for (let i = 0; i < 10; i++) {
      expect(await handler.handle(request())).toHaveProperty("results");
    }

    time += 20_500;
    expect(await handler.handle(request())).toMatchObject(rateLimited(40));
    expect(apiSearch).toHaveBeenCalledTimes(10);
    expect(await handler.handle(request({ guestId: "guest-2" }))).toHaveProperty("results");

    // Refused requests did not extend the window: all 10 are free again
    time += 39_500;
    for (let i = 0; i < 10; i++) {
      expect(await handler.handle(request())).toHaveProperty("results");
    }
  });

  it("reads the method once for requests that arrive together, and not over a limit", async () => {
    const handler = makeHandler();
    await Promise.all([1, 2, 3].map((i) => handler.handle(request({ guestId: `guest-${i}` }))));
    expect(getSearchMethod).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 9; i++) {
      await handler.handle(request());
    }
    getSearchMethod.mockClear();
    expect(await handler.handle(request())).toMatchObject(rateLimited(60));
    expect(getSearchMethod).not.toHaveBeenCalled();
  });

  it("limits the session to 60 searches a minute", async () => {
    const handler = makeHandler();
    for (let i = 0; i < 60; i++) {
      expect(await handler.handle(request({ guestId: `guest-${i}` }))).toHaveProperty("results");
    }

    time += 59_999;
    expect(await handler.handle(request({ guestId: "late" }))).toMatchObject(rateLimited(1));
    time += 1;
    expect(await handler.handle(request({ guestId: "late" }))).toHaveProperty("results");
  });

  it("runs at most 4 searches at once", async () => {
    const finish: (() => void)[] = [];
    apiSearch.mockImplementation(
      () => new Promise((resolve) => finish.push(() => resolve([])))
    );
    const handler = makeHandler();
    const running = [1, 2, 3, 4].map((i) => handler.handle(request({ guestId: `guest-${i}` })));
    await vi.waitFor(() => expect(finish).toHaveLength(4));

    expect(await handler.handle(request({ guestId: "guest-5" }))).toMatchObject(rateLimited(1));
    expect(apiSearch).toHaveBeenCalledTimes(4);

    finish.forEach((done) => done());
    await Promise.all(running);
    apiSearch.mockResolvedValue([]);
    expect(await handler.handle(request({ guestId: "guest-5" }))).toHaveProperty("results");
  });

  it("counts the searches of a burst before any of them ends", async () => {
    const finish = holdSearches();
    const handler = makeHandler();

    const burst = Promise.all(
      [1, 2, 3, 4, 5].map((i) => handler.handle(request({ guestId: `guest-${i}` })))
    );
    await vi.waitFor(() => expect(finish).toHaveLength(4));
    finish.forEach((done) => done());
    const responses = await burst;

    expect(apiSearch).toHaveBeenCalledTimes(4);
    expect(responses.filter((response) => response?.error)).toMatchObject([rateLimited(1)]);
  });

  it("holds the guest limit for requests that arrive together", async () => {
    const handler = makeHandler();
    for (let i = 0; i < 9; i++) {
      await handler.handle(request());
    }

    const responses = await Promise.all([handler.handle(request()), handler.handle(request())]);

    expect(responses.filter((response) => response?.error)).toMatchObject([rateLimited(60)]);
    expect(apiSearch).toHaveBeenCalledTimes(10);
  });

  it("frees the slot of a failed search", async () => {
    const handler = makeHandler();
    for (let i = 0; i < 4; i++) {
      apiSearch.mockRejectedValueOnce(new Error("boom"));
      expect(await handler.handle(request())).toMatchObject({ error: { code: "SEARCH_FAILED" } });
    }

    expect(await handler.handle(request())).toHaveProperty("results");
  });

  it("gives up a search that does not finish and frees its slot", async () => {
    vi.useFakeTimers();
    holdSearches();
    const handler = makeHandler();
    const running = [1, 2, 3, 4].map((i) => handler.handle(request({ guestId: `guest-${i}` })));

    await vi.advanceTimersByTimeAsync(GUEST_SEARCH_TIMEOUT_MS - 1);
    expect(apiSearch).toHaveBeenCalledTimes(4);
    expect(await handler.handle(request({ guestId: "guest-5" }))).toMatchObject(rateLimited(1));

    await vi.advanceTimersByTimeAsync(1);
    for (const response of await Promise.all(running)) {
      expect(response).toMatchObject({ error: { code: "SEARCH_FAILED" } });
    }
    apiSearch.mockResolvedValue([]);
    expect(await handler.handle(request({ guestId: "guest-5" }))).toHaveProperty("results");
  });

  it.each([
    ["succeeds", () => apiSearch.mockResolvedValue([])],
    ["fails", () => apiSearch.mockRejectedValue(new Error("boom"))],
  ])("leaves no timer behind when the search %s", async (_name, arrange) => {
    vi.useFakeTimers();
    arrange();

    await makeHandler().handle(request());

    expect(apiSearch).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("warns again when the search method is lost a second time", async () => {
    const handler = makeHandler();
    apiSearch.mockResolvedValue([]);
    for (const method of ["none", "none", "api", "none", "none"] as const) {
      getSearchMethod.mockResolvedValue(method);
      await handler.handle(request());
    }

    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("gives up reading the search method when the read does not finish", async () => {
    vi.useFakeTimers();
    const handler = makeHandler();
    getSearchMethod.mockReturnValueOnce(new Promise(() => {}));

    const stuck = handler.handle(request({ requestId: "r1" }));
    await vi.advanceTimersByTimeAsync(GUEST_SEARCH_TIMEOUT_MS);
    expect(await stuck).toMatchObject({ error: { code: "SEARCH_FAILED" } });

    // The next request reads the method again instead of waiting on the stuck read
    getSearchMethod.mockResolvedValue("api");
    apiSearch.mockResolvedValue([]);
    expect(await handler.handle(request({ requestId: "r2" }))).toEqual({ requestId: "r2", results: [] });
  });

  it("warns once about payloads it cannot answer, without their content", async () => {
    const handler = makeHandler();

    await handler.handle("secret text");
    await handler.handle({ requestId: 5, query: "secret text" });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(" ")).not.toContain("secret text");
  });

  it.each([
    ["a missing guest id", { guestId: undefined }],
    ["an empty guest id", { guestId: "" }],
    ["a too long guest id", { guestId: "g".repeat(65) }],
    ["a missing query", { query: undefined }],
    ["a query that is not text", { query: 7 }],
    ["a blank query", { query: "   " }],
    ["a too long query", { query: "q".repeat(201) }],
  ])("refuses %s", async (_name, extra) => {
    const response = await makeHandler().handle(request(extra));

    expect(response).toMatchObject({ error: { code: "INVALID_REQUEST" } });
    expect(apiSearch).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    "text",
    {},
    { requestId: "" },
    { requestId: 5 },
    { requestId: "r".repeat(65) },
  ])("gives no answer without a usable requestId (%j)", async (payload) => {
    expect(await makeHandler().handle(payload)).toBeNull();
    expect(apiSearch).not.toHaveBeenCalled();
  });

  it("ignores a request that is delivered again while it runs", async () => {
    const handler = makeHandler();
    const payload = request();

    const first = handler.handle(payload);
    expect(await handler.handle(payload)).toBeNull();
    expect(await first).toHaveProperty("results");
    expect(apiSearch).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });
});
