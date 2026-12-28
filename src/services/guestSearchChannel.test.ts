import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => {
  const channel = {
    on: vi.fn(),
    subscribe: vi.fn(),
    track: vi.fn(),
    send: vi.fn(),
  };
  const client = {
    realtime: { setAuth: vi.fn(), disconnect: vi.fn() },
    channel: vi.fn(),
    removeChannel: vi.fn(),
  };
  return {
    channel,
    client,
    createRealtimeClient: vi.fn(),
    isSupabaseConfigured: vi.fn(),
    getTokens: vi.fn(),
    listenForSignal: vi.fn(),
    getSearchMethod: vi.fn(),
    apiSearch: vi.fn(),
  };
});

vi.mock("./logger", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("./supabase", () => ({
  createRealtimeClient: mocks.createRealtimeClient,
  isSupabaseConfigured: mocks.isSupabaseConfigured,
}));
vi.mock("./auth", () => ({ authService: { getTokens: mocks.getTokens } }));
vi.mock("./appSignals", () => ({
  APP_SIGNALS: {
    TOKENS_REFRESHED: "app:tokens-refreshed",
    USER_LOGGED_OUT: "app:user-logged-out",
  },
  listenForSignal: mocks.listenForSignal,
}));
vi.mock("./youtube", () => ({
  youtubeService: {
    getSearchMethod: mocks.getSearchMethod,
    search: vi.fn(),
    apiSearch: mocks.apiSearch,
  },
}));

import { guestSearchChannel } from "./guestSearchChannel";

const { channel, client } = mocks;
const signals = new Map<string, () => void>();
const unlisten = vi.fn();
let onRequest: (message: { payload: unknown }) => void;
let onStatus: (status: string, err?: Error) => void;

const request = { requestId: "r1", guestId: "guest-1", query: "abba" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetAllMocks();
  signals.clear();
  mocks.isSupabaseConfigured.mockReturnValue(true);
  mocks.createRealtimeClient.mockReturnValue(client);
  mocks.getTokens.mockResolvedValue({ access_token: "token-1" });
  mocks.listenForSignal.mockImplementation(async (signal: string, callback: () => void) => {
    signals.set(signal, callback);
    return unlisten;
  });
  mocks.getSearchMethod.mockResolvedValue("api");
  mocks.apiSearch.mockResolvedValue([]);
  client.realtime.setAuth.mockResolvedValue(undefined);
  client.channel.mockReturnValue(channel);
  client.removeChannel.mockResolvedValue("ok");
  channel.on.mockImplementation((_type, _filter, callback) => {
    onRequest = callback;
    return channel;
  });
  channel.subscribe.mockImplementation((callback) => {
    onStatus = callback;
    return channel;
  });
  channel.track.mockResolvedValue("ok");
  channel.send.mockResolvedValue("ok");
});

afterEach(async () => {
  await guestSearchChannel.stop();
});

describe("guestSearchChannel", () => {
  it("joins the private channel of the session with the token already set", async () => {
    await guestSearchChannel.start("abc");

    expect(client.channel).toHaveBeenCalledExactlyOnceWith("session-search-abc", {
      config: {
        private: true,
        broadcast: { self: false, ack: false },
        presence: { key: "host", enabled: true },
      },
    });
    expect(channel.on).toHaveBeenCalledWith(
      "broadcast",
      { event: "search_request" },
      expect.any(Function)
    );
    expect(client.realtime.setAuth).toHaveBeenCalledExactlyOnceWith("token-1");
    expect(client.realtime.setAuth.mock.invocationCallOrder[0]).toBeLessThan(
      channel.subscribe.mock.invocationCallOrder[0]
    );
  });

  it("tracks presence on every join", async () => {
    await guestSearchChannel.start("abc");
    expect(channel.track).not.toHaveBeenCalled();

    onStatus("SUBSCRIBED");
    onStatus("CHANNEL_ERROR");
    onStatus("SUBSCRIBED");

    expect(channel.track).toHaveBeenCalledTimes(2);
    expect(channel.track).toHaveBeenCalledWith({ role: "host", protocol: 1 });
  });

  it("does nothing when the same session is started again", async () => {
    await guestSearchChannel.start("abc");
    await guestSearchChannel.start("abc");

    expect(client.channel).toHaveBeenCalledTimes(1);
    expect(client.removeChannel).not.toHaveBeenCalled();
  });

  it("leaves the old channel when another session is started", async () => {
    await guestSearchChannel.start("abc");
    await guestSearchChannel.start("def");

    expect(client.removeChannel).toHaveBeenCalledExactlyOnceWith(channel);
    expect(client.channel).toHaveBeenLastCalledWith("session-search-def", expect.anything());
  });

  it("answers a search request", async () => {
    await guestSearchChannel.start("abc");

    onRequest({ payload: request });
    await flush();

    expect(channel.send).toHaveBeenCalledExactlyOnceWith({
      type: "broadcast",
      event: "search_response",
      payload: { requestId: "r1", results: [] },
    });
  });

  it("sends nothing when stopped while the search runs", async () => {
    let finish: () => void = () => {};
    mocks.apiSearch.mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve([])))
    );
    await guestSearchChannel.start("abc");
    onRequest({ payload: request });
    await flush();
    expect(mocks.apiSearch).toHaveBeenCalled();

    await guestSearchChannel.stop();
    finish();
    await flush();

    expect(channel.send).not.toHaveBeenCalled();
  });

  it("survives a failed send", async () => {
    channel.send.mockRejectedValue(new Error("socket gone"));
    await guestSearchChannel.start("abc");

    onRequest({ payload: request });
    await flush();

    expect(channel.send).toHaveBeenCalled();
  });

  it("passes the refreshed token to Realtime", async () => {
    await guestSearchChannel.start("abc");
    mocks.getTokens.mockResolvedValue({ access_token: "token-2" });

    signals.get("app:tokens-refreshed")?.();
    await flush();

    expect(client.realtime.setAuth).toHaveBeenLastCalledWith("token-2");
    expect(client.channel).toHaveBeenCalledTimes(1);
  });

  it("joins again after a token refresh when the channel was closed", async () => {
    await guestSearchChannel.start("abc");
    onStatus("CLOSED");

    signals.get("app:tokens-refreshed")?.();
    await flush();

    expect(client.channel).toHaveBeenCalledTimes(2);
  });

  it("removes the channel and the listeners on stop", async () => {
    await guestSearchChannel.start("abc");

    await guestSearchChannel.stop();
    await guestSearchChannel.stop();

    expect(client.removeChannel).toHaveBeenCalledExactlyOnceWith(channel);
    expect(client.realtime.disconnect).toHaveBeenCalledTimes(1);
    expect(unlisten).toHaveBeenCalledTimes(2);
  });

  it("stops when the user signs out", async () => {
    await guestSearchChannel.start("abc");

    signals.get("app:user-logged-out")?.();
    await flush();

    expect(client.removeChannel).toHaveBeenCalledWith(channel);
  });

  it("does not join when stopped while still starting", async () => {
    let resolveTokens: (tokens: unknown) => void = () => {};
    mocks.getTokens.mockImplementation(() => new Promise((resolve) => (resolveTokens = resolve)));
    const starting = guestSearchChannel.start("abc");
    await flush();

    await guestSearchChannel.stop();
    resolveTokens({ access_token: "token-1" });
    await starting;

    expect(client.channel).not.toHaveBeenCalled();
    expect(unlisten).toHaveBeenCalledTimes(2);
  });

  it("does not throw on a refused join", async () => {
    await guestSearchChannel.start("abc");

    expect(() => onStatus("CHANNEL_ERROR", new Error("Unauthorized"))).not.toThrow();
    expect(() => onStatus("TIMED_OUT")).not.toThrow();
  });

  it("does not subscribe without tokens, and can be started later", async () => {
    mocks.getTokens.mockResolvedValueOnce(null);

    await guestSearchChannel.start("abc");
    expect(client.channel).not.toHaveBeenCalled();
    expect(client.realtime.setAuth).not.toHaveBeenCalled();

    await guestSearchChannel.start("abc");
    expect(client.channel).toHaveBeenCalledTimes(1);
  });

  it("does nothing without Supabase configuration", async () => {
    mocks.isSupabaseConfigured.mockReturnValue(false);

    await guestSearchChannel.start("abc");

    expect(mocks.createRealtimeClient).not.toHaveBeenCalled();
  });

  it("never throws from start or stop", async () => {
    client.realtime.setAuth.mockRejectedValueOnce(new Error("boom"));
    await expect(guestSearchChannel.start("abc")).resolves.toBeUndefined();

    await guestSearchChannel.start("def");
    client.removeChannel.mockRejectedValueOnce(new Error("boom"));
    await expect(guestSearchChannel.stop()).resolves.toBeUndefined();
  });
});
