import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  createRealtimeClient: vi.fn(),
  isSupabaseConfigured: vi.fn(),
  getTokens: vi.fn(),
  listenForSignal: vi.fn(),
  getSearchMethod: vi.fn(),
  search: vi.fn(),
  apiSearch: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("./logger", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: mocks.warn,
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
    USER_LOGGED_IN: "app:user-logged-in",
    TOKENS_REFRESHED: "app:tokens-refreshed",
    USER_LOGGED_OUT: "app:user-logged-out",
  },
  listenForSignal: mocks.listenForSignal,
}));
vi.mock("./youtube", () => ({
  youtubeService: {
    getSearchMethod: mocks.getSearchMethod,
    search: mocks.search,
    apiSearch: mocks.apiSearch,
  },
}));

import { guestSearchChannel } from "./guestSearchChannel";

function fakeChannel() {
  const channel = {
    onRequest: (_message: { payload: unknown }) => {},
    onStatus: (_status: string, _err?: Error) => {},
    on: vi.fn((_type: string, _filter: unknown, callback: (message: unknown) => void) => {
      channel.onRequest = callback;
      return channel;
    }),
    subscribe: vi.fn((callback: (status: string, err?: Error) => void) => {
      channel.onStatus = callback;
      return channel;
    }),
    track: vi.fn().mockResolvedValue("ok"),
    send: vi.fn().mockResolvedValue("ok"),
  };
  return channel;
}

function fakeClient() {
  return {
    realtime: { setAuth: vi.fn().mockResolvedValue(undefined), disconnect: vi.fn() },
    channel: vi.fn((_topic: string, _options: unknown) => {
      const channel = fakeChannel();
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn().mockResolvedValue("ok"),
  };
}

// In the order of creation
let clients: ReturnType<typeof fakeClient>[];
let channels: ReturnType<typeof fakeChannel>[];
const signals = new Map<string, () => void>();
const unlisten = vi.fn();

const request = { requestId: "r1", guestId: "guest-1", query: "abba" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const emit = async (signal: "user-logged-in" | "tokens-refreshed" | "user-logged-out") => {
  signals.get(`app:${signal}`)?.();
  await flush();
};
const joinedTopics = () =>
  clients.flatMap((client) => client.channel.mock.calls.map(([topic]) => topic));
const warnings = () => mocks.warn.mock.calls.map(([message]) => String(message));

beforeEach(() => {
  vi.resetAllMocks();
  clients = [];
  channels = [];
  signals.clear();
  mocks.isSupabaseConfigured.mockReturnValue(true);
  mocks.createRealtimeClient.mockImplementation(() => {
    const client = fakeClient();
    clients.push(client);
    return client;
  });
  mocks.getTokens.mockResolvedValue({ access_token: "token-1" });
  mocks.listenForSignal.mockImplementation(async (signal: string, callback: () => void) => {
    signals.set(signal, callback);
    return () => {
      signals.delete(signal);
      unlisten();
    };
  });
  mocks.getSearchMethod.mockResolvedValue("api");
  mocks.search.mockResolvedValue([]);
  mocks.apiSearch.mockResolvedValue([]);
});

afterEach(async () => {
  await guestSearchChannel.stop();
});

describe("guestSearchChannel", () => {
  it("joins the private channel of the session with the token already set", async () => {
    await guestSearchChannel.start("abc");

    const [client] = clients;
    expect(client.channel).toHaveBeenCalledExactlyOnceWith("session-search-abc", {
      config: {
        private: true,
        broadcast: { self: false, ack: false },
        presence: { key: "host", enabled: true },
      },
    });
    expect(channels[0].on).toHaveBeenCalledWith(
      "broadcast",
      { event: "search_request" },
      expect.any(Function)
    );
    expect(client.realtime.setAuth).toHaveBeenCalledExactlyOnceWith("token-1");
    expect(client.realtime.setAuth.mock.invocationCallOrder[0]).toBeLessThan(
      channels[0].subscribe.mock.invocationCallOrder[0]
    );
  });

  it("tracks presence on every join", async () => {
    await guestSearchChannel.start("abc");
    expect(channels[0].track).not.toHaveBeenCalled();

    channels[0].onStatus("SUBSCRIBED");
    channels[0].onStatus("CHANNEL_ERROR");
    channels[0].onStatus("SUBSCRIBED");

    expect(channels[0].track).toHaveBeenCalledTimes(2);
    expect(channels[0].track).toHaveBeenCalledWith({ role: "host", protocol: 1 });
  });

  it("does nothing when the same session is started again", async () => {
    await guestSearchChannel.start("abc");
    await guestSearchChannel.start("abc");

    expect(joinedTopics()).toEqual(["session-search-abc"]);
    expect(clients[0].removeChannel).not.toHaveBeenCalled();
  });

  it("leaves the old channel when another session is started", async () => {
    await guestSearchChannel.start("abc");
    await guestSearchChannel.start("def");

    expect(clients[0].removeChannel).toHaveBeenCalledExactlyOnceWith(channels[0]);
    expect(clients[0].realtime.disconnect).toHaveBeenCalledTimes(1);
    expect(joinedTopics()).toEqual(["session-search-abc", "session-search-def"]);
    expect(clients[1].removeChannel).not.toHaveBeenCalled();
  });

  it("answers a search request", async () => {
    await guestSearchChannel.start("abc");

    channels[0].onRequest({ payload: request });
    await flush();

    expect(channels[0].send).toHaveBeenCalledExactlyOnceWith({
      type: "broadcast",
      event: "search_response",
      payload: { requestId: "r1", results: [] },
    });
  });

  it("uses the other configured search method", async () => {
    mocks.getSearchMethod.mockResolvedValue("ytdlp");
    await guestSearchChannel.start("abc");

    channels[0].onRequest({ payload: request });
    await flush();

    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("abba", 10);
    expect(mocks.apiSearch).not.toHaveBeenCalled();
  });

  it.each([
    ["stopped", () => guestSearchChannel.stop()],
    ["replaced", () => guestSearchChannel.start("def")],
    ["signed out", () => emit("user-logged-out")],
  ])("sends nothing when %s while the search runs", async (_name, interrupt) => {
    let finish: () => void = () => {};
    mocks.apiSearch.mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve([])))
    );
    await guestSearchChannel.start("abc");
    channels[0].onRequest({ payload: request });
    await flush();
    expect(mocks.apiSearch).toHaveBeenCalled();

    await interrupt();
    finish();
    await flush();

    for (const channel of channels) {
      expect(channel.send).not.toHaveBeenCalled();
    }
  });

  it("survives a failed send", async () => {
    await guestSearchChannel.start("abc");
    channels[0].send.mockRejectedValue(new Error("socket gone"));

    channels[0].onRequest({ payload: request });
    await flush();

    expect(warnings()).toEqual([]);
    expect(channels[0].send).toHaveBeenCalled();
  });

  it.each(["tokens-refreshed", "user-logged-in"] as const)(
    "only passes the token to Realtime on %s while joined",
    async (signal) => {
      await guestSearchChannel.start("abc");
      mocks.getTokens.mockResolvedValue({ access_token: "token-2" });

      await emit(signal);

      expect(clients[0].realtime.setAuth).toHaveBeenLastCalledWith("token-2");
      expect(joinedTopics()).toHaveLength(1);
    }
  );

  it("leaves the channel when signed out while still joining", async () => {
    let resolveTokens: (tokens: unknown) => void = () => {};
    mocks.getTokens.mockImplementationOnce(() => new Promise((resolve) => (resolveTokens = resolve)));
    const starting = guestSearchChannel.start("abc");
    await flush();

    await emit("user-logged-out");
    resolveTokens({ access_token: "token-1" });
    await starting;
    await flush();

    expect(clients[0].removeChannel).toHaveBeenCalledExactlyOnceWith(channels[0]);
    expect(clients[0].realtime.disconnect).toHaveBeenCalled();
  });

  it("joins once when both sign-in signals arrive together", async () => {
    mocks.getTokens.mockResolvedValueOnce(null);
    await guestSearchChannel.start("abc");

    signals.get("app:user-logged-in")?.();
    signals.get("app:tokens-refreshed")?.();
    await flush();

    expect(joinedTopics()).toEqual(["session-search-abc"]);
  });

  it("joins again after a token refresh when the channel was closed", async () => {
    await guestSearchChannel.start("abc");
    channels[0].onStatus("CLOSED");

    await emit("tokens-refreshed");

    expect(joinedTopics()).toEqual(["session-search-abc", "session-search-abc"]);
    expect(clients[0].realtime.disconnect).toHaveBeenCalled();
  });

  it("removes the channel and the listeners on stop", async () => {
    await guestSearchChannel.start("abc");

    await guestSearchChannel.stop();
    await guestSearchChannel.stop();

    expect(clients[0].removeChannel).toHaveBeenCalledExactlyOnceWith(channels[0]);
    expect(clients[0].realtime.disconnect).toHaveBeenCalledTimes(1);
    expect(unlisten).toHaveBeenCalledTimes(3);
  });

  it.each(["tokens-refreshed", "user-logged-in"] as const)(
    "leaves on sign-out and joins again on %s",
    async (signal) => {
      await guestSearchChannel.start("abc");
      mocks.getTokens.mockResolvedValue(null);

      await emit("user-logged-out");

      expect(clients[0].removeChannel).toHaveBeenCalledExactlyOnceWith(channels[0]);
      expect(clients[0].realtime.disconnect).toHaveBeenCalled();
      expect(unlisten).not.toHaveBeenCalled();
      channels[0].onRequest({ payload: request });
      await flush();
      expect(mocks.apiSearch).not.toHaveBeenCalled();

      mocks.getTokens.mockResolvedValue({ access_token: "token-2" });
      await emit(signal);

      expect(joinedTopics()).toEqual(["session-search-abc", "session-search-abc"]);
      expect(clients.at(-1)?.realtime.setAuth).toHaveBeenCalledWith("token-2");
      channels[1].onStatus("SUBSCRIBED");
      channels[1].onRequest({ payload: request });
      await flush();
      expect(channels[1].track).toHaveBeenCalledTimes(1);
      expect(channels[1].send).toHaveBeenCalledTimes(1);
      expect(channels[0].send).not.toHaveBeenCalled();
    }
  );

  it("leaves when a token refresh ends without tokens, and warns once", async () => {
    await guestSearchChannel.start("abc");
    mocks.getTokens.mockResolvedValue(null);

    await emit("tokens-refreshed");
    await emit("tokens-refreshed");

    expect(clients[0].removeChannel).toHaveBeenCalledExactlyOnceWith(channels[0]);
    expect(joinedTopics()).toHaveLength(1);
    expect(warnings()).toEqual(["No access token, guest search relay is waiting for sign-in"]);
  });

  it("does not join when stopped while still starting", async () => {
    let resolveTokens: (tokens: unknown) => void = () => {};
    mocks.getTokens.mockImplementation(() => new Promise((resolve) => (resolveTokens = resolve)));
    const starting = guestSearchChannel.start("abc");
    await flush();

    await guestSearchChannel.stop();
    resolveTokens({ access_token: "token-1" });
    await starting;

    expect(joinedTopics()).toEqual([]);
    expect(unlisten).toHaveBeenCalledTimes(3);
  });

  it("keeps the relay after a refused join and logs each reason", async () => {
    await guestSearchChannel.start("abc");
    const [channel] = channels;

    channel.onStatus("CHANNEL_ERROR");
    channel.onStatus("CHANNEL_ERROR", new Error("Unauthorized"));
    channel.onStatus("CHANNEL_ERROR", new Error("Unauthorized"));
    channel.onStatus("CHANNEL_ERROR", new Error("No policy"));
    channel.onStatus("TIMED_OUT");
    // A server error arrives as its payload, without a message
    channel.onStatus("CHANNEL_ERROR", {} as Error);
    await flush();

    expect(warnings()).toEqual([
      "Guest search channel CHANNEL_ERROR",
      "Guest search channel CHANNEL_ERROR: Unauthorized",
      "Guest search channel CHANNEL_ERROR: No policy",
      "Guest search channel TIMED_OUT",
      "Guest search channel CHANNEL_ERROR",
    ]);
    expect(clients[0].removeChannel).not.toHaveBeenCalled();
    expect(clients[0].realtime.disconnect).not.toHaveBeenCalled();

    channel.onStatus("SUBSCRIBED");
    channel.onRequest({ payload: request });
    await flush();

    expect(channel.track).toHaveBeenCalledTimes(1);
    expect(channel.send).toHaveBeenCalledTimes(1);
  });

  it("waits for sign-in when there is no token at start", async () => {
    mocks.getTokens.mockResolvedValue(null);
    await guestSearchChannel.start("abc");
    expect(joinedTopics()).toEqual([]);

    mocks.getTokens.mockResolvedValue({ access_token: "token-1" });
    await emit("user-logged-in");

    expect(joinedTopics()).toEqual(["session-search-abc"]);
  });

  it.each([
    ["a sign-out", () => emit("user-logged-out")],
    [
      "a lost sign-in",
      async () => {
        mocks.getTokens.mockResolvedValue(null);
        await emit("tokens-refreshed");
      },
    ],
  ])("no longer joins when stopped after %s", async (_name, lose) => {
    await guestSearchChannel.start("abc");
    await lose();

    await guestSearchChannel.stop();
    mocks.getTokens.mockResolvedValue({ access_token: "token-1" });
    await emit("user-logged-in");
    await emit("tokens-refreshed");

    expect(unlisten).toHaveBeenCalledTimes(3);
    expect(joinedTopics()).toHaveLength(1);
  });

  it("no longer joins when stopped while waiting for the first sign-in", async () => {
    mocks.getTokens.mockResolvedValue(null);
    await guestSearchChannel.start("abc");

    await guestSearchChannel.stop();
    mocks.getTokens.mockResolvedValue({ access_token: "token-1" });
    await emit("user-logged-in");
    await emit("tokens-refreshed");

    expect(unlisten).toHaveBeenCalledTimes(3);
    expect(joinedTopics()).toEqual([]);
  });

  it("does nothing without Supabase configuration", async () => {
    mocks.isSupabaseConfigured.mockReturnValue(false);

    await guestSearchChannel.start("abc");

    expect(mocks.createRealtimeClient).not.toHaveBeenCalled();
  });

  it("stays dormant after a failed join and tries again", async () => {
    mocks.getTokens.mockRejectedValueOnce({ type: "Keychain", message: "locked" });
    await expect(guestSearchChannel.start("abc")).resolves.toBeUndefined();
    expect(joinedTopics()).toEqual([]);

    mocks.createRealtimeClient.mockImplementationOnce(() => {
      const client = fakeClient();
      client.realtime.setAuth.mockRejectedValue(new Error("boom"));
      clients.push(client);
      return client;
    });
    await emit("tokens-refreshed");
    expect(joinedTopics()).toEqual([]);
    expect(clients.at(-1)?.realtime.disconnect).toHaveBeenCalled();

    await emit("tokens-refreshed");
    expect(joinedTopics()).toEqual(["session-search-abc"]);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("boom"))],
    ["answers with an error", () => Promise.resolve("error")],
  ])("disconnects when leaving %s", async (_name, leave) => {
    await guestSearchChannel.start("abc");
    clients[0].removeChannel.mockImplementation(leave);
    clients[0].realtime.disconnect.mockImplementation(() => {
      throw new Error("boom");
    });

    await expect(guestSearchChannel.stop()).resolves.toBeUndefined();

    expect(clients[0].realtime.disconnect).toHaveBeenCalled();
    expect(warnings()).toContainEqual(expect.stringContaining("Failed to leave"));
  });
});
