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
  // One client per relay: a reused one may still be disconnecting from the last
  // channel, and then would not connect again
  client: SupabaseClient | null;
  channel: RealtimeChannel | null;
  closed: boolean;
  unlisten: UnlistenFn[];
}

// The running relay. Work that outlives it compares against this and gives up.
let current: Relay | null = null;

async function onRequest(relay: Relay, channel: RealtimeChannel, payload: unknown): Promise<void> {
  try {
    if (current !== relay) return;
    const response = await relay.handler.handle(payload);
    // The session may have been stopped or replaced while the search ran
    if (!response || current !== relay || relay.channel !== channel) return;

    const result = await channel.send({
      type: "broadcast",
      event: GUEST_SEARCH_RESPONSE_EVENT,
      payload: response,
    });
    if (result !== "ok") {
      log.warn(`Failed to send a search response: ${result}`);
    }
  } catch (error) {
    log.error("Failed to answer a search request:", error);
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
  let lastStatus = "";

  channel
    .on("broadcast", { event: GUEST_SEARCH_REQUEST_EVENT }, ({ payload }) => {
      void onRequest(relay, channel, payload);
    })
    .subscribe((status, err) => {
      if (current !== relay || relay.channel !== channel) return;
      const state: string = status;
      const changed = state !== lastStatus;
      lastStatus = state;

      if (state === "SUBSCRIBED") {
        log.info("Listening for guest searches");
        // Tracked on every join: a rejoin loses the presence
        channel
          .track({ role: "host", protocol: GUEST_SEARCH_PROTOCOL })
          .then((result) => {
            if (result !== "ok") log.warn(`Failed to track presence: ${result}`);
          })
          .catch((error) => log.warn("Failed to track presence:", error));
        return;
      }
      relay.closed = state === "CLOSED";
      if (changed) {
        log.warn(`Guest search channel ${state}${err ? `: ${err.message}` : ""}`);
      }
    });
}

/** Gives the Realtime connection the stored access token. False when there is none. */
async function applyToken(relay: Relay, client: SupabaseClient): Promise<boolean> {
  const tokens = await authService.getTokens();
  // An empty token would make the client fall back to the anonymous key
  if (current !== relay || !tokens?.access_token) return false;
  await client.realtime.setAuth(tokens.access_token);
  return current === relay;
}

async function onTokensRefreshed(relay: Relay): Promise<void> {
  try {
    const { client } = relay;
    if (!client || !(await applyToken(relay, client))) return;
    // Realtime rejoins after errors, but not a channel the server has closed
    if (relay.closed) {
      join(relay, client);
    }
  } catch (error) {
    log.warn("Failed to pass the refreshed token to Realtime:", error);
  }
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
    if (relay.client && relay.channel) {
      await relay.client.removeChannel(relay.channel);
    }
    log.debug("Guest search relay stopped");
  } catch (error) {
    log.warn("Failed to leave the guest search channel:", error);
  } finally {
    // A failed leave keeps the socket, and with it the presence, open
    relay.client?.realtime.disconnect();
  }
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
    unlisten: [],
  };
  current = relay;

  try {
    await stopped;
    if (current !== relay) return;

    // Signing out leaves the hosted session in the store, so it is watched here
    const loggedOut = await listenForSignal(APP_SIGNALS.USER_LOGGED_OUT, () => {
      if (current === relay) void stop();
    });
    if (!keep(relay, loggedOut)) return;
    const refreshed = await listenForSignal(APP_SIGNALS.TOKENS_REFRESHED, () => {
      void onTokensRefreshed(relay);
    });
    if (!keep(relay, refreshed)) return;

    const client = createRealtimeClient();
    relay.client = client;
    if (!(await applyToken(relay, client))) {
      if (current === relay) {
        log.warn("No access token, guest search relay not started");
        await stop();
      }
      return;
    }
    join(relay, client);
  } catch (error) {
    log.error("Failed to start the guest search relay:", error);
    if (current === relay) {
      await stop();
    }
  }
}

export const guestSearchChannel = { start, stop };
