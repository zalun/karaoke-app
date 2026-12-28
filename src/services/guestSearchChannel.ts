/**
 * Keeps the app on the hosted session's private Realtime channel and answers
 * the guests' song searches there. Nothing here may break hosting: errors are
 * logged, never thrown.
 */

import type { UnlistenFn } from "@tauri-apps/api/event";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { APP_SIGNALS, listenForSignal } from "./appSignals";
import { authService } from "./auth";
import {
  createGuestSearchHandler,
  describeError,
  guestSearchTopic,
  GUEST_SEARCH_PROTOCOL,
  GUEST_SEARCH_REQUEST_EVENT,
  GUEST_SEARCH_RESPONSE_EVENT,
} from "./guestSearch";
import { createLogger } from "./logger";
import { createRealtimeClient, isSupabaseConfigured } from "./supabase";
import { youtubeService } from "./youtube";

const log = createLogger("GuestSearchChannel");

interface Relay {
  sessionId: string;
  handler: ReturnType<typeof createGuestSearchHandler>;
  // Both null while dormant. A fresh client for each join: a reused one may still
  // be disconnecting from the last channel, and then would not connect again
  client: SupabaseClient | null;
  channel: RealtimeChannel | null;
  closed: boolean;
  // The wait for sign-in is logged, until the next join
  waiting: boolean;
  // The joins and leaves that signals ask for, one after another
  queue: Promise<void>;
  unlisten: UnlistenFn[];
}

// The running relay. Work that outlives it compares against this and gives up.
let current: Relay | null = null;

/** False once the relay was stopped or replaced, or has left this channel. */
function isLive(relay: Relay, channel: RealtimeChannel): boolean {
  return current === relay && relay.channel === channel;
}

async function onRequest(relay: Relay, channel: RealtimeChannel, payload: unknown): Promise<void> {
  try {
    if (!isLive(relay, channel)) return;
    const response = await relay.handler.handle(payload);
    // The session may have been stopped or replaced, or the channel left, meanwhile
    if (!response || !isLive(relay, channel)) return;

    const result = await channel.send({
      type: "broadcast",
      event: GUEST_SEARCH_RESPONSE_EVENT,
      payload: response,
    });
    if (result !== "ok") {
      log.warn(`Failed to send a search response: ${result}`);
    }
  } catch (error) {
    log.error(`Failed to answer a search request: ${describeError(error)}`);
  }
}

function join(relay: Relay, client: SupabaseClient): void {
  const channel = client.channel(guestSearchTopic(relay.sessionId), {
    config: {
      private: true,
      broadcast: { self: false, ack: false },
      // Without `enabled` the join asks for no presence, as there is no presence listener
      presence: { key: "host", enabled: true },
    },
  });
  relay.channel = channel;
  relay.closed = false;
  relay.waiting = false;
  let lastWarning = "";

  channel
    .on("broadcast", { event: GUEST_SEARCH_REQUEST_EVENT }, ({ payload }) => {
      void onRequest(relay, channel, payload);
    })
    .subscribe((status, err) => {
      if (!isLive(relay, channel)) return;
      const state: string = status;

      if (state === "SUBSCRIBED") {
        lastWarning = "";
        log.info("Listening for guest searches");
        // Tracked on every join: a rejoin loses the presence
        channel
          .track({ role: "host", protocol: GUEST_SEARCH_PROTOCOL })
          .then((result) => {
            if (result !== "ok") log.warn(`Failed to track presence: ${result}`);
          })
          .catch((error) => log.warn(`Failed to track presence: ${describeError(error)}`));
        return;
      }
      relay.closed = state === "CLOSED";
      // A server error arrives as its payload, which may have no message
      const warning = `Guest search channel ${state}${err?.message ? `: ${err.message}` : ""}`;
      if (warning !== lastWarning) {
        lastWarning = warning;
        log.warn(warning);
      }
    });
}

/**
 * Gives the Realtime connection the stored access token. False when there is
 * none, or when the relay was replaced or stopped meanwhile.
 */
async function applyToken(relay: Relay, client: SupabaseClient): Promise<boolean> {
  const tokens = await authService.getTokens();
  // An empty token would make the client fall back to the anonymous key
  if (current !== relay || !tokens?.access_token) return false;
  await client.realtime.setAuth(tokens.access_token);
  return current === relay;
}

/** Removes the channel, which ends the host presence, and drops its client. */
async function leave(relay: Relay): Promise<void> {
  const { client, channel } = relay;
  if (!client) return;
  // Cleared first: the old channel's callbacks must find it gone
  relay.client = null;
  relay.channel = null;

  try {
    if (channel) {
      const result = await client.removeChannel(channel);
      if (result !== "ok") log.warn(`Failed to leave the guest search channel: ${result}`);
    }
  } catch (error) {
    log.warn(`Failed to leave the guest search channel: ${describeError(error)}`);
  } finally {
    // A failed leave keeps the socket, and with it the presence, open
    try {
      client.realtime.disconnect();
    } catch (error) {
      log.warn(`Failed to disconnect from Realtime: ${describeError(error)}`);
    }
  }
}

/** Leaves the channel but keeps the relay, so that a later sign-in joins again. */
async function goDormant(relay: Relay): Promise<void> {
  if (!relay.waiting) {
    relay.waiting = true;
    log.warn("No access token, guest search relay is waiting for sign-in");
  }
  await leave(relay);
}

/** Passes the token to the joined channel, or joins when there is none. */
async function connect(relay: Relay): Promise<void> {
  // Realtime rejoins after errors, but not a channel the server has closed
  const joined = relay.closed ? null : relay.client;
  if (joined) {
    if (!(await applyToken(relay, joined)) && current === relay) await goDormant(relay);
    return;
  }

  await leave(relay);
  if (current !== relay) return;
  try {
    const client = createRealtimeClient();
    relay.client = client;
    if (await applyToken(relay, client)) {
      join(relay, client);
    } else if (current === relay) {
      await goDormant(relay);
    }
  } catch (error) {
    await leave(relay);
    throw error;
  }
}

/**
 * Runs the joins and leaves that signals ask for one at a time: the signals
 * arrive back to back. stop() does not wait in this queue. The returned promise
 * never rejects.
 */
function enqueue(relay: Relay, step: (relay: Relay) => Promise<void>): Promise<void> {
  relay.queue = relay.queue.then(async () => {
    if (current !== relay) return;
    try {
      await step(relay);
    } catch (error) {
      log.error(`Failed to connect the guest search relay: ${describeError(error)}`);
    }
  });
  return relay.queue;
}

/** Keeps the unlisten function for stop(), or calls it if the relay is already gone. */
function keep(relay: Relay, unlisten: UnlistenFn): boolean {
  if (current !== relay) {
    unlisten();
    return false;
  }
  relay.unlisten.push(unlisten);
  return true;
}

async function stop(): Promise<void> {
  const relay = current;
  if (!relay) return;
  current = null;

  try {
    relay.unlisten.forEach((unlisten) => unlisten());
  } catch (error) {
    log.warn(`Failed to remove the guest search listeners: ${describeError(error)}`);
  }
  await leave(relay);
  log.debug("Guest search relay stopped");
}

async function start(hostedSessionId: string): Promise<void> {
  if (current?.sessionId === hostedSessionId) return;

  const stopped = stop();
  if (!isSupabaseConfigured()) {
    log.debug("Supabase is not configured, guest search relay is off");
    return stopped;
  }

  // Claimed before the first await, so a later stop() or start() wins
  const relay: Relay = {
    sessionId: hostedSessionId,
    handler: createGuestSearchHandler({
      getSearchMethod: () => youtubeService.getSearchMethod(),
      search: (query, maxResults) => youtubeService.search(query, maxResults),
      apiSearch: (query, maxResults) => youtubeService.apiSearch(query, maxResults),
    }),
    client: null,
    channel: null,
    closed: false,
    waiting: false,
    queue: Promise.resolve(),
    unlisten: [],
  };
  current = relay;

  try {
    await stopped;
    if (current !== relay) return;

    // Signing out leaves the hosted session in the store, so it is watched here
    const loggedOut = await listenForSignal(APP_SIGNALS.USER_LOGGED_OUT, () => {
      void enqueue(relay, goDormant);
    });
    if (!keep(relay, loggedOut)) return;
    // USER_LOGGED_IN also comes with the periodic profile refreshes
    for (const signal of [APP_SIGNALS.USER_LOGGED_IN, APP_SIGNALS.TOKENS_REFRESHED]) {
      const signedIn = await listenForSignal(signal, () => {
        void enqueue(relay, connect);
      });
      if (!keep(relay, signedIn)) return;
    }

    await enqueue(relay, connect);
  } catch (error) {
    // Without the listeners nothing would retry
    log.error(`Failed to start the guest search relay: ${describeError(error)}`);
    if (current === relay) {
      await stop();
    }
  }
}

export const guestSearchChannel = { start, stop };
