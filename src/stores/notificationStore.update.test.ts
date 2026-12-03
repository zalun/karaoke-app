import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useNotificationStore } from "./notificationStore";

vi.mock("../services", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  APP_SIGNALS: {
    NOTIFICATION_SHOWING: "app:notification-showing",
    NOTIFICATION_HIDDEN: "app:notification-hidden",
  },
  emitSignal: vi.fn().mockResolvedValue(undefined),
}));

/** info auto-hide (4000 ms) plus the hide animation (300 ms) */
const INFO_HIDE_MS = 4300;

function showInfo(message: string): string {
  useNotificationStore.getState().notify("info", message);
  return useNotificationStore.getState().current!.id;
}

describe("notificationStore.update", () => {
  beforeEach(() => {
    useNotificationStore.setState({
      current: null,
      lastNotification: null,
      isVisible: false,
      isHiding: false,
      showLast: false,
      moreCount: 0,
    });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces the message of the visible notification", () => {
    const id = showInfo("Downloading…");

    expect(useNotificationStore.getState().update(id, "Downloading: 50%")).toBe(true);

    const state = useNotificationStore.getState();
    expect(state.current?.message).toBe("Downloading: 50%");
    expect(state.current?.id).toBe(id);
    expect(state.lastNotification?.message).toBe("Downloading: 50%");
  });

  it("keeps the notification on screen while updates arrive", () => {
    const id = showInfo("Downloading…");

    vi.advanceTimersByTime(3000);
    useNotificationStore.getState().update(id, "Downloading: 50%");
    vi.advanceTimersByTime(3000);

    expect(useNotificationStore.getState().isVisible).toBe(true);

    vi.advanceTimersByTime(INFO_HIDE_MS);
    expect(useNotificationStore.getState().isVisible).toBe(false);
  });

  it("does nothing for a notification that is no longer visible", () => {
    const id = showInfo("Downloading…");
    useNotificationStore.getState().dismiss();

    expect(useNotificationStore.getState().update(id, "Downloading: 50%")).toBe(false);
    expect(useNotificationStore.getState().current?.message).toBe("Downloading…");
  });

  it("does nothing for another notification's id", () => {
    showInfo("Downloading…");

    expect(useNotificationStore.getState().update("other-id", "Downloading: 50%")).toBe(false);
    expect(useNotificationStore.getState().current?.message).toBe("Downloading…");
  });
});
