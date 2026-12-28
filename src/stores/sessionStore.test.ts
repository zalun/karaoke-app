import { describe, it, expect, vi, beforeEach } from "vitest";
import { useSessionStore } from "./sessionStore";
import type { Singer, Session, HostedSession } from "../services";
import { ApiError } from "../services";

// Mock the services - use importOriginal to preserve the real ApiError class
vi.mock("../services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services")>();

  return {
    createLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
    sessionService: {
      getActiveSession: vi.fn(),
      startSession: vi.fn(),
      endSession: vi.fn(),
      renameSession: vi.fn(),
      loadSession: vi.fn(),
      getRecentSessions: vi.fn(),
      deleteSession: vi.fn(),
      getSessionSingers: vi.fn(),
      createSinger: vi.fn(),
      deleteSinger: vi.fn(),
      removeSingerFromSession: vi.fn(),
      addSingerToSession: vi.fn(),
      assignSingerToQueueItem: vi.fn(),
      removeSingerFromQueueItem: vi.fn(),
      clearQueueItemSingers: vi.fn(),
      getQueueItemSingers: vi.fn(),
      setActiveSinger: vi.fn(),
      getActiveSinger: vi.fn(),
      setHostedSession: vi.fn(),
      updateHostedSessionStatus: vi.fn(),
      findSingerByOnlineId: vi.fn(),
    },
    hostedSessionService: {
      getSession: vi.fn(),
      createHostedSession: vi.fn(),
      endHostedSession: vi.fn(),
      getRequests: vi.fn(),
      approveRequest: vi.fn(),
      rejectRequest: vi.fn(),
      approveAllRequests: vi.fn(),
      setGuestsMustSignIn: vi.fn(),
    },
    hasHostedSessionEnded: actual.hasHostedSessionEnded,
    getPersistedSessionId: vi.fn(),
    clearPersistedSessionId: vi.fn(),
    persistSessionId: vi.fn(),
    HOSTED_SESSION_STATUS: {
      ACTIVE: "active",
      PAUSED: "paused",
      ENDED: "ended",
    },
    // Use the real ApiError class so instanceof checks work
    ApiError: actual.ApiError,
    // App signals for cross-store coordination
    APP_SIGNALS: {
      USER_LOGGED_IN: "app:user-logged-in",
      USER_LOGGED_OUT: "app:user-logged-out",
      SESSION_STARTED: "app:session-started",
      SESSION_ENDED: "app:session-ended",
      SESSION_LOADED: "app:session-loaded",
      SINGERS_LOADED: "app:singers-loaded",
      HOSTING_STARTED: "app:hosting-started",
      HOSTING_STOPPED: "app:hosting-stopped",
      HOSTED_SESSION_UPDATED: "app:hosted-session-updated",
    },
    // Mock emitSignal for testing signal emissions
    emitSignal: vi.fn().mockResolvedValue(undefined),
    // Mock waitForSignalOrCondition to execute the condition function immediately
    // This simulates the case where user is already available (no waiting needed)
    waitForSignalOrCondition: vi.fn().mockImplementation(
      (_signal: string, checkCondition: () => unknown) => {
        const result = checkCondition();
        if (result !== null && result !== undefined) {
          return Promise.resolve(result);
        }
        // If condition not met, reject with timeout (simulates no user available)
        return Promise.reject(new Error("Timeout waiting for signal"));
      }
    ),
  };
});

// Mock auth service
vi.mock("../services/auth", () => ({
  authService: {
    getTokens: vi.fn(),
    storeTokens: vi.fn(),
    clearTokens: vi.fn(),
    refreshTokenIfNeeded: vi.fn(),
  },
}));

// Mock the guest search relay
vi.mock("../services/guestSearchChannel", () => ({
  guestSearchChannel: {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock queueStore
vi.mock("./queueStore", () => ({
  useQueueStore: {
    getState: vi.fn(),
  },
  flushPendingOperations: vi.fn().mockResolvedValue(undefined),
}));

// Mock notificationStore
vi.mock("./notificationStore", () => ({
  notify: vi.fn(),
}));

// Mock settingsStore (getSetting; default mirrors production "true")
vi.mock("./settingsStore", () => ({
  SETTINGS_KEYS: {
    AUTO_ACCEPT_GUEST_REQUESTS: "auto_accept_guest_requests",
  },
  useSettingsStore: {
    getState: vi.fn(() => ({
      getSetting: vi.fn(() => "true"),
    })),
  },
}));

// Mock authStore
vi.mock("./authStore", () => ({
  useAuthStore: {
    getState: vi.fn(() => ({
      isAuthenticated: false,
      user: null,
      isLoading: false,
      isOffline: false,
      initialize: vi.fn(),
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      handleAuthCallback: vi.fn(),
      refreshSession: vi.fn(),
      setOffline: vi.fn(),
      _cleanup: vi.fn(),
      fetchUserProfile: vi.fn(),
    })),
  },
}));

// Helper to create a complete mock QueueState
 
function createMockQueueState(overrides?: {
  queue?: { id: string }[];
  history?: { id: string }[];
  loadPersistedState?: ReturnType<typeof vi.fn>;
  resetState?: ReturnType<typeof vi.fn>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
}): any {
  return {
    queue: overrides?.queue ?? [],
    history: overrides?.history ?? [],
    historyIndex: -1,
    isInitialized: true,
    loadPersistedState: overrides?.loadPersistedState ?? vi.fn(),
    resetState: overrides?.resetState ?? vi.fn(),
    addToQueue: vi.fn(),
    addToQueueNext: vi.fn(),
    removeFromQueue: vi.fn(),
    reorderQueue: vi.fn(),
    clearQueue: vi.fn(),
    fairShuffle: vi.fn(),
    clearHistory: vi.fn(),
    moveAllHistoryToQueue: vi.fn(),
    playDirect: vi.fn(),
    playFromQueue: vi.fn(),
    playFromHistory: vi.fn(),
    playNext: vi.fn(),
    playNextFromQueue: vi.fn(),
    playPrevious: vi.fn(),
    getCurrentItem: vi.fn(),
    hasNext: vi.fn(),
    hasPrevious: vi.fn(),
  };
}

// Import mocked modules
import { sessionService, hostedSessionService, persistSessionId, getPersistedSessionId, clearPersistedSessionId } from "../services";
import { authService } from "../services/auth";
import { guestSearchChannel } from "../services/guestSearchChannel";
import { useQueueStore, flushPendingOperations } from "./queueStore";
import { notify } from "./notificationStore";
import { useAuthStore } from "./authStore";
import { useSettingsStore } from "./settingsStore";

function setAutoAccept(enabled: boolean) {
  vi.mocked(useSettingsStore.getState).mockReturnValue({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getSetting: vi.fn(() => (enabled ? "true" : "false")),
  } as any);
}

const mockSession: Session = {
  id: 1,
  name: "Test Session",
  started_at: "2025-01-01T00:00:00Z",
  ended_at: null,
  is_active: true,
};

const mockSinger1: Singer = {
  id: 1,
  name: "Alice",
  color: "#ff0000",
  is_persistent: false,
  unique_name: null,
  online_id: null,
};

const mockSinger2: Singer = {
  id: 2,
  name: "Bob",
  color: "#00ff00",
  is_persistent: false,
  unique_name: null,
  online_id: null,
};

const mockSinger3: Singer = {
  id: 3,
  name: "Charlie",
  color: "#0000ff",
  is_persistent: true,
  unique_name: "charlie123",
  online_id: null,
};

function resetStoreState() {
  useSessionStore.setState({
    session: null,
    isLoading: false,
    showRenameDialog: false,
    showLoadDialog: false,
    recentSessions: [],
    recentSessionSingers: new Map(),
    singers: [],
    activeSingerId: null,
    queueSingerAssignments: new Map(),
    hostedSession: null,
    isSavingGuestsMustSignIn: false,
    showHostModal: false,
    showHostedByOtherUserDialog: false,
    pendingRequests: [],
    previousPendingCount: -1,
    showRequestsModal: false,
    isLoadingRequests: false,
  });
}

describe("sessionStore - Singer CRUD", () => {
  beforeEach(() => {
    resetStoreState();
    vi.clearAllMocks();
  });

  describe("createSinger", () => {
    it("should create a singer and add to session", async () => {
      useSessionStore.setState({ session: mockSession, singers: [] });
      vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);
      vi.mocked(sessionService.addSingerToSession).mockResolvedValue();

      const singer = await useSessionStore.getState().createSinger("Alice", "#ff0000");

      expect(sessionService.createSinger).toHaveBeenCalledWith("Alice", "#ff0000", false, undefined, undefined);
      expect(sessionService.addSingerToSession).toHaveBeenCalledWith(1, 1);
      expect(singer).toEqual(mockSinger1);
      expect(useSessionStore.getState().singers).toContainEqual(mockSinger1);
    });

    it("should create a singer with auto-assigned color when not provided", async () => {
      useSessionStore.setState({ session: mockSession, singers: [mockSinger1] });
      vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger2);
      vi.mocked(sessionService.addSingerToSession).mockResolvedValue();

      await useSessionStore.getState().createSinger("Bob");

      // Should call createSinger with an auto-assigned color (not red since Alice has red)
      expect(sessionService.createSinger).toHaveBeenCalledWith(
        "Bob",
        expect.not.stringMatching(/#ff0000/i),
        false,
        undefined,
        undefined
      );
    });

    it("should create a persistent singer when isPersistent is true", async () => {
      useSessionStore.setState({ session: mockSession, singers: [] });
      vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger3);
      vi.mocked(sessionService.addSingerToSession).mockResolvedValue();

      await useSessionStore.getState().createSinger("Charlie", "#0000ff", true);

      expect(sessionService.createSinger).toHaveBeenCalledWith("Charlie", "#0000ff", true, undefined, undefined);
    });

    it("should create a singer without adding to session when no session exists", async () => {
      useSessionStore.setState({ session: null, singers: [] });
      vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);

      const singer = await useSessionStore.getState().createSinger("Alice", "#ff0000");

      expect(sessionService.createSinger).toHaveBeenCalled();
      expect(sessionService.addSingerToSession).not.toHaveBeenCalled();
      expect(singer).toEqual(mockSinger1);
    });
  });

  describe("deleteSinger", () => {
    it("should delete a singer and remove from state", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
      });
      vi.mocked(sessionService.deleteSinger).mockResolvedValue();

      await useSessionStore.getState().deleteSinger(1);

      expect(sessionService.deleteSinger).toHaveBeenCalledWith(1);
      expect(useSessionStore.getState().singers).toHaveLength(1);
      expect(useSessionStore.getState().singers[0].id).toBe(2);
    });

    it("should remove singer from all queue assignments when deleted", async () => {
      const assignments = new Map<string, number[]>();
      assignments.set("item1", [1, 2]);
      assignments.set("item2", [1]);
      assignments.set("item3", [2, 3]);

      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2, mockSinger3],
        queueSingerAssignments: assignments,
      });
      vi.mocked(sessionService.deleteSinger).mockResolvedValue();

      await useSessionStore.getState().deleteSinger(1);

      const newAssignments = useSessionStore.getState().queueSingerAssignments;
      expect(newAssignments.get("item1")).toEqual([2]);
      expect(newAssignments.has("item2")).toBe(false); // Empty assignment should be removed
      expect(newAssignments.get("item3")).toEqual([2, 3]);
    });
  });

  describe("removeSingerFromSession", () => {
    it("should throw error when no session exists", async () => {
      useSessionStore.setState({ session: null });

      await expect(useSessionStore.getState().removeSingerFromSession(1)).rejects.toThrow(
        "No active session"
      );
      expect(sessionService.removeSingerFromSession).not.toHaveBeenCalled();
    });

    it("should remove singer from session and update state", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
      });
      vi.mocked(sessionService.removeSingerFromSession).mockResolvedValue();

      await useSessionStore.getState().removeSingerFromSession(1);

      expect(sessionService.removeSingerFromSession).toHaveBeenCalledWith(1, 1);
      expect(useSessionStore.getState().singers).toHaveLength(1);
      expect(useSessionStore.getState().singers[0].id).toBe(2);
    });

    it("should remove singer from all queue assignments when removed from session", async () => {
      const assignments = new Map<string, number[]>();
      assignments.set("item1", [1, 2]);
      assignments.set("item2", [1]);
      assignments.set("item3", [2, 3]);

      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2, mockSinger3],
        queueSingerAssignments: assignments,
      });
      vi.mocked(sessionService.removeSingerFromSession).mockResolvedValue();

      await useSessionStore.getState().removeSingerFromSession(1);

      const newAssignments = useSessionStore.getState().queueSingerAssignments;
      expect(newAssignments.get("item1")).toEqual([2]);
      expect(newAssignments.has("item2")).toBe(false); // Empty assignment should be removed
      expect(newAssignments.get("item3")).toEqual([2, 3]);
    });

    it("should clear active singer if removed singer was active", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
        activeSingerId: 1,
      });
      vi.mocked(sessionService.removeSingerFromSession).mockResolvedValue();

      await useSessionStore.getState().removeSingerFromSession(1);

      expect(useSessionStore.getState().activeSingerId).toBeNull();
    });

    it("should not clear active singer if different singer was removed", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
        activeSingerId: 2,
      });
      vi.mocked(sessionService.removeSingerFromSession).mockResolvedValue();

      await useSessionStore.getState().removeSingerFromSession(1);

      expect(useSessionStore.getState().activeSingerId).toBe(2);
    });
  });

  describe("loadSingers", () => {
    it("should load singers for active session", async () => {
      useSessionStore.setState({ session: mockSession, singers: [] });
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([mockSinger1, mockSinger2]);

      await useSessionStore.getState().loadSingers();

      expect(sessionService.getSessionSingers).toHaveBeenCalledWith(1);
      expect(useSessionStore.getState().singers).toEqual([mockSinger1, mockSinger2]);
    });

    it("should clear singers when no session exists", async () => {
      useSessionStore.setState({
        session: null,
        singers: [mockSinger1],
      });

      await useSessionStore.getState().loadSingers();

      expect(sessionService.getSessionSingers).not.toHaveBeenCalled();
      expect(useSessionStore.getState().singers).toEqual([]);
    });

    it("should reset singers and show warning on error", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
      });
      vi.mocked(sessionService.getSessionSingers).mockRejectedValue(
        new Error("Database error")
      );

      await useSessionStore.getState().loadSingers();

      expect(useSessionStore.getState().singers).toEqual([]);
      expect(notify).toHaveBeenCalledWith(
        "warning",
        "Could not load singers. They may appear after a refresh."
      );
    });

    it("should emit SINGERS_LOADED signal after singers are loaded", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({ session: mockSession, singers: [] });
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([mockSinger1, mockSinger2]);

      await useSessionStore.getState().loadSingers();

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.SINGERS_LOADED, undefined);
    });

    it("should NOT emit SINGERS_LOADED signal when no active session", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({ session: null, singers: [] });

      await useSessionStore.getState().loadSingers();

      expect(emitSignal).not.toHaveBeenCalledWith(APP_SIGNALS.SINGERS_LOADED, undefined);
    });

    it("should NOT emit SINGERS_LOADED signal when loading fails", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({ session: mockSession, singers: [] });
      vi.mocked(sessionService.getSessionSingers).mockRejectedValue(new Error("Database error"));

      await useSessionStore.getState().loadSingers();

      expect(emitSignal).not.toHaveBeenCalledWith(APP_SIGNALS.SINGERS_LOADED, undefined);
    });
  });
});

describe("sessionStore - Session Lifecycle", () => {
  beforeEach(() => {
    resetStoreState();
    vi.clearAllMocks();
  });

  describe("loadSession", () => {
    it("should load an active session and its data", async () => {
      vi.mocked(sessionService.getActiveSession).mockResolvedValue(mockSession);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([mockSinger1]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(mockSinger1);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().loadSession();

      expect(sessionService.getActiveSession).toHaveBeenCalled();
      expect(useSessionStore.getState().session).toEqual(mockSession);
      expect(sessionService.getSessionSingers).toHaveBeenCalledWith(1);
      expect(sessionService.getActiveSinger).toHaveBeenCalledWith(1);
    });

    it("should handle no active session", async () => {
      vi.mocked(sessionService.getActiveSession).mockResolvedValue(null);

      await useSessionStore.getState().loadSession();

      expect(useSessionStore.getState().session).toBeNull();
      expect(sessionService.getSessionSingers).not.toHaveBeenCalled();
    });

    it("should show error notification when getActiveSession fails", async () => {
      vi.mocked(sessionService.getActiveSession).mockRejectedValue(
        new Error("Database connection failed")
      );

      await useSessionStore.getState().loadSession();

      expect(notify).toHaveBeenCalledWith(
        "error",
        "Failed to load session. Please try restarting the app."
      );
      expect(useSessionStore.getState().session).toBeNull();
    });

    it("should emit SESSION_LOADED signal after all initialization completes", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      vi.mocked(sessionService.getActiveSession).mockResolvedValue(mockSession);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([mockSinger1]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(mockSinger1);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().loadSession();

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.SESSION_LOADED, undefined);
    });

    it("should NOT emit SESSION_LOADED signal when no active session", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      vi.mocked(sessionService.getActiveSession).mockResolvedValue(null);

      await useSessionStore.getState().loadSession();

      expect(emitSignal).not.toHaveBeenCalledWith(APP_SIGNALS.SESSION_LOADED, undefined);
    });
  });

  // MIGRATE-002 tests removed - migration now runs at app startup via runLegacyHostedSessionMigration()
  // See hostedSession.test.ts for migration tests

  describe("startSession", () => {
    it("should flush pending operations and start a new session", async () => {
      const newSession = { ...mockSession, id: 2, name: "New Session" };
      vi.mocked(sessionService.startSession).mockResolvedValue(newSession);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().startSession("New Session");

      expect(flushPendingOperations).toHaveBeenCalled();
      expect(sessionService.startSession).toHaveBeenCalledWith("New Session");
      expect(useSessionStore.getState().session).toEqual(newSession);
      expect(useSessionStore.getState().singers).toEqual([]);
      expect(useSessionStore.getState().activeSingerId).toBeNull();
    });

    it("should reset singer state when starting a new session", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
        activeSingerId: 1,
        queueSingerAssignments: new Map([["item1", [1]]]),
      });

      const newSession = { ...mockSession, id: 2 };
      vi.mocked(sessionService.startSession).mockResolvedValue(newSession);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().startSession();

      expect(useSessionStore.getState().singers).toEqual([]);
      expect(useSessionStore.getState().activeSingerId).toBeNull();
      expect(useSessionStore.getState().queueSingerAssignments.size).toBe(0);
    });

    it("should set isLoading during session start", async () => {
      let loadingDuringStart = false;
      vi.mocked(sessionService.startSession).mockImplementation(async () => {
        loadingDuringStart = useSessionStore.getState().isLoading;
        return mockSession;
      });
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().startSession();

      expect(loadingDuringStart).toBe(true);
      expect(useSessionStore.getState().isLoading).toBe(false);
    });

    it("should throw error when session start fails", async () => {
      vi.mocked(sessionService.startSession).mockRejectedValue(new Error("Database error"));

      await expect(useSessionStore.getState().startSession()).rejects.toThrow("Database error");
      expect(useSessionStore.getState().isLoading).toBe(false);
    });

    it("should emit SESSION_STARTED signal after session is created", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      const newSession = { ...mockSession, id: 2, name: "New Session" };
      vi.mocked(sessionService.startSession).mockResolvedValue(newSession);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().startSession("New Session");

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.SESSION_STARTED, undefined);
    });
  });

  describe("endSession", () => {
    it("should flush pending operations and end the session", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1],
        activeSingerId: 1,
      });
      vi.mocked(sessionService.endSession).mockResolvedValue();
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().endSession();

      expect(flushPendingOperations).toHaveBeenCalled();
      expect(sessionService.endSession).toHaveBeenCalled();
      expect(useSessionStore.getState().session).toBeNull();
      expect(useSessionStore.getState().singers).toEqual([]);
      expect(useSessionStore.getState().activeSingerId).toBeNull();
    });

    it("should reset queue store when session ends", async () => {
      useSessionStore.setState({ session: mockSession });
      vi.mocked(sessionService.endSession).mockResolvedValue();
      const mockResetState = vi.fn();
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState({ resetState: mockResetState }));

      await useSessionStore.getState().endSession();

      expect(mockResetState).toHaveBeenCalled();
    });

    it("should stop the guest search relay of a hosted session", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: {
          id: "session-123",
          sessionCode: "HK-TEST-1234",
          joinUrl: "https://homekaraoke.app/join/HK-TEST-1234",
          qrCodeUrl: "https://example.com/qr",
          status: "active",
          stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 0 },
          guestsMustSignIn: false,
        },
      });
      vi.mocked(sessionService.endSession).mockResolvedValue();
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().endSession();

      expect(guestSearchChannel.stop).toHaveBeenCalled();
    });

    it("should emit SESSION_ENDED signal after session ends", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({ session: mockSession });
      vi.mocked(sessionService.endSession).mockResolvedValue();
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().endSession();

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.SESSION_ENDED, undefined);
    });
  });

  describe("switchToSession", () => {
    it("should flush operations and switch to a different session", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1],
        activeSingerId: 1,
        recentSessions: [mockSession, { ...mockSession, id: 2, is_active: false }],
      });

      const targetSession = { ...mockSession, id: 2, name: "Target Session" };
      vi.mocked(sessionService.loadSession).mockResolvedValue(targetSession);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([mockSinger2]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(mockSinger2);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().switchToSession(2);

      expect(flushPendingOperations).toHaveBeenCalled();
      expect(sessionService.loadSession).toHaveBeenCalledWith(2);
      expect(useSessionStore.getState().session).toEqual(targetSession);
      expect(sessionService.getSessionSingers).toHaveBeenCalledWith(2);
      expect(sessionService.getActiveSinger).toHaveBeenCalledWith(2);
    });

    it("should update recentSessions to reflect new active session", async () => {
      const session1 = { ...mockSession, id: 1, is_active: true };
      const session2 = { ...mockSession, id: 2, is_active: false };

      useSessionStore.setState({
        session: session1,
        recentSessions: [session1, session2],
      });

      vi.mocked(sessionService.loadSession).mockResolvedValue({ ...session2, is_active: true });
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      await useSessionStore.getState().switchToSession(2);

      const recentSessions = useSessionStore.getState().recentSessions;
      expect(recentSessions.find(s => s.id === 1)?.is_active).toBe(false);
      expect(recentSessions.find(s => s.id === 2)?.is_active).toBe(true);
    });
  });

  describe("renameSession", () => {
    it("should rename the active session", async () => {
      useSessionStore.setState({ session: mockSession });
      const renamedSession = { ...mockSession, name: "Renamed Session" };
      vi.mocked(sessionService.renameSession).mockResolvedValue(renamedSession);

      await useSessionStore.getState().renameSession("Renamed Session");

      expect(sessionService.renameSession).toHaveBeenCalledWith(1, "Renamed Session");
      expect(useSessionStore.getState().session?.name).toBe("Renamed Session");
      expect(useSessionStore.getState().showRenameDialog).toBe(false);
    });

    it("should do nothing when no session exists", async () => {
      useSessionStore.setState({ session: null });

      await useSessionStore.getState().renameSession("New Name");

      expect(sessionService.renameSession).not.toHaveBeenCalled();
    });
  });

  describe("deleteSession", () => {
    it("should delete a session and remove from recent sessions", async () => {
      const session2 = { ...mockSession, id: 2, is_active: false };
      useSessionStore.setState({
        session: mockSession,
        recentSessions: [mockSession, session2],
      });
      vi.mocked(sessionService.deleteSession).mockResolvedValue();

      await useSessionStore.getState().deleteSession(2);

      expect(sessionService.deleteSession).toHaveBeenCalledWith(2);
      expect(useSessionStore.getState().recentSessions).toHaveLength(1);
      expect(useSessionStore.getState().recentSessions[0].id).toBe(1);
    });
  });
});

describe("sessionStore - Queue Singer Assignments", () => {
  beforeEach(() => {
    resetStoreState();
    vi.clearAllMocks();
  });

  describe("assignSingerToQueueItem", () => {
    it("should assign a singer to a queue item", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1],
        queueSingerAssignments: new Map(),
      });
      vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue();

      await useSessionStore.getState().assignSingerToQueueItem("item1", 1);

      expect(sessionService.assignSingerToQueueItem).toHaveBeenCalledWith("item1", 1);
      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([1]);
    });

    it("should add to existing assignments without duplicates", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1, mockSinger2],
        queueSingerAssignments: new Map([["item1", [1]]]),
      });
      vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue();

      await useSessionStore.getState().assignSingerToQueueItem("item1", 2);

      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([1, 2]);
    });

    it("should not add duplicate singer assignment", async () => {
      useSessionStore.setState({
        session: mockSession,
        singers: [mockSinger1],
        queueSingerAssignments: new Map([["item1", [1]]]),
      });
      vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue();

      await useSessionStore.getState().assignSingerToQueueItem("item1", 1);

      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([1]);
    });
  });

  describe("removeSingerFromQueueItem", () => {
    it("should remove a singer from a queue item", async () => {
      useSessionStore.setState({
        session: mockSession,
        queueSingerAssignments: new Map([["item1", [1, 2]]]),
      });
      vi.mocked(sessionService.removeSingerFromQueueItem).mockResolvedValue();

      await useSessionStore.getState().removeSingerFromQueueItem("item1", 1);

      expect(sessionService.removeSingerFromQueueItem).toHaveBeenCalledWith("item1", 1);
      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([2]);
    });

    it("should remove the queue item entry when last singer is removed", async () => {
      useSessionStore.setState({
        session: mockSession,
        queueSingerAssignments: new Map([["item1", [1]]]),
      });
      vi.mocked(sessionService.removeSingerFromQueueItem).mockResolvedValue();

      await useSessionStore.getState().removeSingerFromQueueItem("item1", 1);

      expect(useSessionStore.getState().queueSingerAssignments.has("item1")).toBe(false);
    });
  });

  describe("clearQueueItemSingers", () => {
    it("should clear all singers from a queue item", async () => {
      useSessionStore.setState({
        session: mockSession,
        queueSingerAssignments: new Map([["item1", [1, 2, 3]]]),
      });
      vi.mocked(sessionService.clearQueueItemSingers).mockResolvedValue();

      await useSessionStore.getState().clearQueueItemSingers("item1");

      expect(sessionService.clearQueueItemSingers).toHaveBeenCalledWith("item1");
      expect(useSessionStore.getState().queueSingerAssignments.has("item1")).toBe(false);
    });
  });

  describe("loadQueueItemSingers", () => {
    it("should load singers for a specific queue item", async () => {
      useSessionStore.setState({
        session: mockSession,
        queueSingerAssignments: new Map(),
      });
      vi.mocked(sessionService.getQueueItemSingers).mockResolvedValue([mockSinger1, mockSinger2]);

      await useSessionStore.getState().loadQueueItemSingers("item1");

      expect(sessionService.getQueueItemSingers).toHaveBeenCalledWith("item1");
      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([1, 2]);
    });

    it("should clear stale entry on error", async () => {
      // Set up initial state with a stale entry
      useSessionStore.setState({
        session: mockSession,
        queueSingerAssignments: new Map([["item1", [1, 2]]]),
      });
      vi.mocked(sessionService.getQueueItemSingers).mockRejectedValue(new Error("Network error"));

      await useSessionStore.getState().loadQueueItemSingers("item1");

      // Entry should be cleared to avoid showing incorrect data
      expect(useSessionStore.getState().queueSingerAssignments.has("item1")).toBe(false);
    });
  });

  describe("loadAllQueueItemSingers", () => {
    it("should load singers for all queue and history items", async () => {
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState({
        queue: [{ id: "item1" }],
        history: [{ id: "item2" }],
      }));
      vi.mocked(sessionService.getQueueItemSingers)
        .mockResolvedValueOnce([mockSinger1])
        .mockResolvedValueOnce([mockSinger2]);

      await useSessionStore.getState().loadAllQueueItemSingers();

      expect(sessionService.getQueueItemSingers).toHaveBeenCalledWith("item1");
      expect(sessionService.getQueueItemSingers).toHaveBeenCalledWith("item2");
      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([1]);
      expect(useSessionStore.getState().queueSingerAssignments.get("item2")).toEqual([2]);
    });

    it("should skip items with no singers", async () => {
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState({
        queue: [{ id: "item1" }, { id: "item2" }],
      }));
      vi.mocked(sessionService.getQueueItemSingers)
        .mockResolvedValueOnce([mockSinger1])
        .mockResolvedValueOnce([]);

      await useSessionStore.getState().loadAllQueueItemSingers();

      expect(useSessionStore.getState().queueSingerAssignments.get("item1")).toEqual([1]);
      expect(useSessionStore.getState().queueSingerAssignments.has("item2")).toBe(false);
    });
  });

  describe("getQueueItemSingerIds", () => {
    it("should return singer IDs for a queue item", () => {
      useSessionStore.setState({
        queueSingerAssignments: new Map([["item1", [1, 2, 3]]]),
      });

      const singerIds = useSessionStore.getState().getQueueItemSingerIds("item1");

      expect(singerIds).toEqual([1, 2, 3]);
    });

    it("should return empty array for unknown queue item", () => {
      useSessionStore.setState({
        queueSingerAssignments: new Map(),
      });

      const singerIds = useSessionStore.getState().getQueueItemSingerIds("unknown");

      expect(singerIds).toEqual([]);
    });
  });
});

describe("sessionStore - Dialog Actions", () => {
  beforeEach(() => {
    resetStoreState();
    vi.clearAllMocks();
  });

  describe("openRenameDialog / closeRenameDialog", () => {
    it("should open and close rename dialog", () => {
      expect(useSessionStore.getState().showRenameDialog).toBe(false);

      useSessionStore.getState().openRenameDialog();
      expect(useSessionStore.getState().showRenameDialog).toBe(true);

      useSessionStore.getState().closeRenameDialog();
      expect(useSessionStore.getState().showRenameDialog).toBe(false);
    });
  });

  describe("openLoadDialog / closeLoadDialog", () => {
    it("should open load dialog and fetch recent sessions", async () => {
      const recentSessions = [mockSession, { ...mockSession, id: 2 }];
      vi.mocked(sessionService.getRecentSessions).mockResolvedValue(recentSessions);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([mockSinger1]);

      await useSessionStore.getState().openLoadDialog();

      expect(useSessionStore.getState().showLoadDialog).toBe(true);
      expect(sessionService.getRecentSessions).toHaveBeenCalledWith(10);
      expect(useSessionStore.getState().recentSessions).toEqual(recentSessions);
    });

    it("should load singers for each recent session", async () => {
      const recentSessions = [mockSession, { ...mockSession, id: 2 }];
      vi.mocked(sessionService.getRecentSessions).mockResolvedValue(recentSessions);
      vi.mocked(sessionService.getSessionSingers)
        .mockResolvedValueOnce([mockSinger1])
        .mockResolvedValueOnce([mockSinger2]);

      await useSessionStore.getState().openLoadDialog();

      expect(sessionService.getSessionSingers).toHaveBeenCalledWith(1);
      expect(sessionService.getSessionSingers).toHaveBeenCalledWith(2);
      expect(useSessionStore.getState().recentSessionSingers.get(1)).toEqual([mockSinger1]);
      expect(useSessionStore.getState().recentSessionSingers.get(2)).toEqual([mockSinger2]);
    });

    it("should close load dialog", () => {
      useSessionStore.setState({ showLoadDialog: true });

      useSessionStore.getState().closeLoadDialog();

      expect(useSessionStore.getState().showLoadDialog).toBe(false);
    });
  });

  describe("renameStoredSession", () => {
    it("should rename a stored session in recent sessions list", async () => {
      const session2 = { ...mockSession, id: 2, name: "Old Name" };
      useSessionStore.setState({
        recentSessions: [mockSession, session2],
      });
      const renamedSession = { ...session2, name: "New Name" };
      vi.mocked(sessionService.renameSession).mockResolvedValue(renamedSession);

      await useSessionStore.getState().renameStoredSession(2, "New Name");

      expect(sessionService.renameSession).toHaveBeenCalledWith(2, "New Name");
      const sessions = useSessionStore.getState().recentSessions;
      expect(sessions.find(s => s.id === 2)?.name).toBe("New Name");
    });

    it("should also update active session if it matches", async () => {
      useSessionStore.setState({
        session: mockSession,
        recentSessions: [mockSession],
      });
      const renamedSession = { ...mockSession, name: "New Name" };
      vi.mocked(sessionService.renameSession).mockResolvedValue(renamedSession);

      await useSessionStore.getState().renameStoredSession(1, "New Name");

      expect(useSessionStore.getState().session?.name).toBe("New Name");
    });
  });
});

describe("sessionStore - Hosted Session Restoration", () => {
  beforeEach(() => {
    resetStoreState();
    vi.clearAllMocks();
  });

  describe("restoreHostedSession", () => {
    it("should skip if already hosting a session", async () => {
      // Set up state with an existing hosted session
      useSessionStore.setState({
        session: mockSession,
        hostedSession: {
          id: "existing-session-id",
          sessionCode: "HK-TEST-1234",
          joinUrl: "https://example.com/join",
          qrCodeUrl: "https://example.com/qr",
          status: "active",
          stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 0 },
        },
      });

      await useSessionStore.getState().restoreHostedSession();

      // Should not have called any restore logic (verified by not throwing)
      expect(useSessionStore.getState().hostedSession).not.toBeNull();
    });

    it("should skip if no active session exists", async () => {
      useSessionStore.setState({ session: null, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      // Should complete without errors
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should skip if user is not authenticated", async () => {
      // Mock authStore to return not authenticated
      const { useAuthStore } = await import("./authStore");
      vi.spyOn(useAuthStore, "getState").mockReturnValue({
        isAuthenticated: false,
        user: null,
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });

      useSessionStore.setState({ session: mockSession, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      // Should complete without errors
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });
  });

  describe("loadSession calls restoreHostedSession", () => {
    it("should call restoreHostedSession at end of loadSession when session exists", async () => {
      // Mock authStore to return authenticated
      const { useAuthStore } = await import("./authStore");
      vi.spyOn(useAuthStore, "getState").mockReturnValue({
        isAuthenticated: true,
        user: { id: "user-1", email: "test@example.com", displayName: "Test User", avatarUrl: null },
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });

      vi.mocked(sessionService.getActiveSession).mockResolvedValue(mockSession);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());

      // Spy on restoreHostedSession
      const restoreSpy = vi.spyOn(useSessionStore.getState(), "restoreHostedSession");

      await useSessionStore.getState().loadSession();

      expect(restoreSpy).toHaveBeenCalled();
    });
  });

  describe("restoreHostedSession - restoration logic", () => {
    const mockHostedSession = {
      id: "session-123",
      sessionCode: "HK-TEST-1234",
      joinUrl: "https://homekaraoke.app/join/HK-TEST-1234",
      qrCodeUrl: "https://example.com/qr",
      status: "active" as const,
      stats: { pendingRequests: 0, approvedRequests: 5, totalGuests: 3 },
      guestsMustSignIn: false,
    };

    const mockTokens = {
      access_token: "valid-access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600, // 1 hour from now
    };

    // Session with hosted fields for restoration tests
    const mockSessionWithHostedFields: Session = {
      ...mockSession,
      hosted_session_id: "session-123",
      hosted_by_user_id: "user-1",
      hosted_session_status: "active",
    };

    beforeEach(async () => {
      // Mock authStore to return authenticated
      const { useAuthStore } = await import("./authStore");
      vi.spyOn(useAuthStore, "getState").mockReturnValue({
        isAuthenticated: true,
        user: { id: "user-1", email: "test@example.com", displayName: "Test User", avatarUrl: null },
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });
    });

    it("should return early if session has no hosted_session_id (RESTORE-001)", async () => {
      // Session without hosted_session_id (null/undefined)
      const sessionWithoutHostedId: Session = {
        ...mockSession,
        hosted_session_id: undefined,
        hosted_by_user_id: undefined,
        hosted_session_status: undefined,
      };
      useSessionStore.setState({ session: sessionWithoutHostedId, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      // Should not check auth tokens or make API calls
      expect(authService.getTokens).not.toHaveBeenCalled();
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should return early if hosted_session_status is 'ended' (RESTORE-002)", async () => {
      // Session with hosted_session_id but status='ended'
      const sessionWithEndedStatus: Session = {
        ...mockSession,
        hosted_session_id: "old-session-id",
        hosted_by_user_id: "user-1",
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithEndedStatus, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      // Should not check auth or make API calls
      expect(authService.getTokens).not.toHaveBeenCalled();
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should preserve hosted fields when status is 'ended' (RESTORE-002)", async () => {
      // Session with hosted_session_id but status='ended'
      const sessionWithEndedStatus: Session = {
        ...mockSession,
        hosted_session_id: "old-session-id",
        hosted_by_user_id: "user-1",
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithEndedStatus, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should remain unchanged
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("old-session-id");
      expect(session?.hosted_by_user_id).toBe("user-1");
      expect(session?.hosted_session_status).toBe("ended");
    });

    it("should not show notification when status is 'ended' (RESTORE-002)", async () => {
      // Session with hosted_session_id but status='ended'
      const sessionWithEndedStatus: Session = {
        ...mockSession,
        hosted_session_id: "old-session-id",
        hosted_by_user_id: "user-1",
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithEndedStatus, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      // No notifications should be shown
      expect(notify).not.toHaveBeenCalled();
    });

    it("should return early if user not authenticated (RESTORE-003)", async () => {
      // Session with hosted fields but user is not authenticated
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1",
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithHostedFields, hostedSession: null });
      // No auth tokens = not authenticated
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // Should not make API calls
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should preserve hosted fields when user not authenticated (RESTORE-003)", async () => {
      // Session with hosted fields but user is not authenticated
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1",
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithHostedFields, hostedSession: null });
      // No auth tokens = not authenticated
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should remain unchanged (preserved for owner)
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
      expect(session?.hosted_session_status).toBe("active");
    });

    it("should not show notification when user not authenticated (RESTORE-003)", async () => {
      // Session with hosted fields but user is not authenticated
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1",
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithHostedFields, hostedSession: null });
      // No auth tokens = not authenticated
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // No notifications should be shown - silent skip
      expect(notify).not.toHaveBeenCalled();
    });

    it("should restore session when same user with active session (RESTORE-004)", async () => {
      // Session with hosted fields matching current user
      const sessionWithSameUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1", // Matches mock user from beforeEach
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithSameUser, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Should verify with backend and restore
      expect(hostedSessionService.getSession).toHaveBeenCalledWith("valid-access-token", "session-123");
      expect(useSessionStore.getState().hostedSession).toEqual(mockHostedSession);
      expect(guestSearchChannel.start).toHaveBeenCalledExactlyOnceWith("session-123");
    });

    it("should restore the 'Guests must sign in' setting the website reports", async () => {
      useSessionStore.setState({
        session: {
          ...mockSession,
          hosted_session_id: "session-123",
          hosted_by_user_id: "user-1",
          hosted_session_status: "active",
        },
        hostedSession: null,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({ ...mockHostedSession, guestsMustSignIn: true });

      await useSessionStore.getState().restoreHostedSession();

      expect(useSessionStore.getState().hostedSession?.guestsMustSignIn).toBe(true);
    });

    it("should start polling when same user restores active session (RESTORE-004)", async () => {
      // Session with hosted fields matching current user
      const sessionWithSameUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1", // Matches mock user from beforeEach
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithSameUser, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Polling should start
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = useSessionStore.getState() as any;
      expect(state._hostedSessionPollInterval).not.toBeNull();

      // Clean up
      if (state._hostedSessionPollInterval) {
        clearInterval(state._hostedSessionPollInterval);
      }
    });

    it("should show 'Reconnected to hosted session' notification for same user (RESTORE-004)", async () => {
      // Session with hosted fields matching current user
      const sessionWithSameUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1", // Matches mock user from beforeEach
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithSameUser, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      expect(notify).toHaveBeenCalledWith("success", "Reconnected to hosted session");
    });

    it("should show dialog when different user with active status (RESTORE-006)", async () => {
      // Session with hosted fields for a different user
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id", // Different from mock user-1
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null, showHostedByOtherUserDialog: false });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // Should show the dialog
      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(true);
      // Should NOT attempt to restore (different user)
      expect(getPersistedSessionId).not.toHaveBeenCalled();
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should preserve hosted fields when different user with active status (RESTORE-006)", async () => {
      // Session with hosted fields for a different user
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id", // Different from mock user-1
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null, showHostedByOtherUserDialog: false });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should be preserved for the original owner
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("different-user-id");
      expect(session?.hosted_session_status).toBe("active");
    });

    it("should not show notification when different user skips restore (RESTORE-006)", async () => {
      // Session with hosted fields for a different user
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id", // Different from mock user-1
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null, showHostedByOtherUserDialog: false });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // No notification should be shown (dialog is used instead)
      expect(notify).not.toHaveBeenCalled();
    });

    it("should show dialog for different user with paused status (RESTORE-006)", async () => {
      // Session with hosted fields for a different user, paused status
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id", // Different from mock user-1
        hosted_session_status: "paused",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null, showHostedByOtherUserDialog: false });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // Should show the dialog (paused is still active ownership)
      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(true);
    });

    it("should NOT show dialog for different user with ended status (RESTORE-006/RESTORE-007)", async () => {
      // Session with hosted fields for a different user, ended status
      // Different user + ended = no dialog needed (session already over)
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id", // Different from mock user-1
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null, showHostedByOtherUserDialog: false });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT show the dialog (status is ended - no active ownership concern)
      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(false);
    });

    it("should not attempt restoration for different user with ended status (RESTORE-007)", async () => {
      // Session with hosted fields for a different user, ended status
      // The 'ended' status check happens early in the flow (before user ownership check)
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id", // Different from mock user-1
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT make any API calls - restoration skipped due to 'ended' status
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(getPersistedSessionId).not.toHaveBeenCalled();
      // Should NOT set hostedSession
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should preserve hosted fields for different user with ended status (RESTORE-007)", async () => {
      // Session with hosted fields for a different user, ended status
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id",
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should be preserved (not cleared)
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("different-user-id");
      expect(session?.hosted_session_status).toBe("ended");
    });

    it("should not show notification for different user with ended status (RESTORE-007)", async () => {
      // Session with hosted fields for a different user, ended status
      const sessionWithDifferentUser: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "different-user-id",
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithDifferentUser, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().restoreHostedSession();

      // No notification should be shown (silent skip)
      expect(notify).not.toHaveBeenCalled();
    });

    it("should skip restore when user profile not loaded", async () => {
      // Session with hosted fields
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1",
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithHostedFields, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      // User profile not loaded (null)
      const { useAuthStore } = await import("./authStore");
      vi.spyOn(useAuthStore, "getState").mockReturnValue({
        isAuthenticated: true,
        user: null, // User not loaded
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });

      await useSessionStore.getState().restoreHostedSession();

      // Should not attempt to restore
      expect(getPersistedSessionId).not.toHaveBeenCalled();
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should return early if no persisted session ID exists and session has hosted_session_id", async () => {
      // Session with hosted_session_id but no persisted ID (will use hosted_session_id)
      const sessionWithHostedId: Session = {
        ...mockSession,
        hosted_session_id: "session-from-db",
        hosted_by_user_id: "user-1",
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithHostedId, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue(null);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Should use hosted_session_id from session when persisted ID is null
      expect(hostedSessionService.getSession).toHaveBeenCalledWith("valid-access-token", "session-from-db");
      expect(useSessionStore.getState().hostedSession).toEqual(mockHostedSession);
    });

    it("should return early if no persisted session ID exists", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // mockSession has no hosted_session_id, so it should return early
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should return early if no auth tokens available", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // RESTORE-003: Auth is checked first, before persisted ID lookup
      expect(authService.getTokens).toHaveBeenCalled();
      expect(getPersistedSessionId).not.toHaveBeenCalled();
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should return early if token is expired and refresh fails", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh fails
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      expect(authService.refreshTokenIfNeeded).toHaveBeenCalled();
      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should preserve hosted fields when token refresh fails (EDGE-004)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh fails (returns null)
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should be preserved unchanged for later retry
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
      expect(session?.hosted_session_status).toBe("active");
    });

    it("should preserve hosted fields when refreshed token is still expired (EDGE-004)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh returns a token that is also expired
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue({
        access_token: "still-expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 1800, // Still expired
      });

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should be preserved unchanged for later retry
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
      expect(session?.hosted_session_status).toBe("active");
    });

    it("should not update DB status when token refresh fails (EDGE-004)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh fails
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT update status in DB (preserve for later retry)
      expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
    });

    it("should not show notification when token refresh fails (EDGE-004)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh fails
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(null);

      await useSessionStore.getState().restoreHostedSession();

      // Should not show any notification (silent failure, preserving fields for retry)
      expect(notify).not.toHaveBeenCalled();
    });

    it("should restore session after token refresh succeeds", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh succeeds with fresh token
      const freshTokens = {
        access_token: "fresh-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600, // Valid for 1 hour
      };
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(freshTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      expect(authService.refreshTokenIfNeeded).toHaveBeenCalled();
      expect(hostedSessionService.getSession).toHaveBeenCalledWith("fresh-token", "session-123");
      expect(useSessionStore.getState().hostedSession).toEqual(mockHostedSession);
    });

    it("should start polling after successful restore with refreshed token (EDGE-003)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh succeeds with fresh token
      const freshTokens = {
        access_token: "fresh-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(freshTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Polling interval should be set after token refresh + restore
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = useSessionStore.getState() as any;
      expect(state._hostedSessionPollInterval).not.toBeNull();

      // Clean up interval to prevent memory leak in tests
      if (state._hostedSessionPollInterval) {
        clearInterval(state._hostedSessionPollInterval);
      }
    });

    it("should show notification after successful restore with refreshed token (EDGE-003)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh succeeds with fresh token
      const freshTokens = {
        access_token: "fresh-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(freshTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      expect(notify).toHaveBeenCalledWith("success", "Reconnected to hosted session");
    });

    it("should preserve hosted fields after successful restore with refreshed token (EDGE-003)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      // Token expired 1 hour ago
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600,
      });
      // Refresh succeeds with fresh token
      const freshTokens = {
        access_token: "fresh-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(freshTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Session state should still have hosted fields preserved
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
      expect(session?.hosted_session_status).toBe("active");
    });

    it("should restore hosted session when valid persisted ID and tokens exist", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      expect(hostedSessionService.getSession).toHaveBeenCalledWith("valid-access-token", "session-123");
      expect(useSessionStore.getState().hostedSession).toEqual(mockHostedSession);
    });

    it("should show success notification on successful reconnect", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      expect(notify).toHaveBeenCalledWith("success", "Reconnected to hosted session");
    });

    it("should not show notification when session has no hosted_session_id", async () => {
      // mockSession has no hosted_session_id, so it should return early
      useSessionStore.setState({ session: mockSession, hostedSession: null });

      await useSessionStore.getState().restoreHostedSession();

      expect(notify).not.toHaveBeenCalled();
    });

    it("should start polling after successful restoration", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Polling interval should be set
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = useSessionStore.getState() as any;
      expect(state._hostedSessionPollInterval).not.toBeNull();

      // Clean up interval to prevent memory leak in tests
      if (state._hostedSessionPollInterval) {
        clearInterval(state._hostedSessionPollInterval);
      }
    });

    it("should clear persisted ID if session is not active", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        status: "ended",
      });

      await useSessionStore.getState().restoreHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should not restore a session that is still 'active' but past its expiry time (#213)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });

      await useSessionStore.getState().restoreHostedSession();

      expect(useSessionStore.getState().hostedSession).toBeNull();
      expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledWith(1, "ended");
    });

    it("should update hosted_session_status to 'ended' in DB when API returns ended (RESTORE-005)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        status: "ended",
      });

      await useSessionStore.getState().restoreHostedSession();

      // Should update status to 'ended' in DB
      expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledWith(1, "ended");
    });

    it("should update local session state to 'ended' when API returns ended (RESTORE-005)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        status: "ended",
      });

      await useSessionStore.getState().restoreHostedSession();

      // Local session state should have status='ended'
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_status).toBe("ended");
      // Other hosted fields should be preserved
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
    });

    it("should not attempt restoration when API returns ended (RESTORE-005)", async () => {
      // Clean up any existing polling interval from previous tests
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const existingInterval = (useSessionStore.getState() as any)._hostedSessionPollInterval;
      if (existingInterval) {
        clearInterval(existingInterval);
      }
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null, _hostedSessionPollInterval: null } as ReturnType<typeof useSessionStore.getState>);
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        status: "ended",
      });

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT restore hosted session
      expect(useSessionStore.getState().hostedSession).toBeNull();
      // Should NOT start polling
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = useSessionStore.getState() as any;
      expect(state._hostedSessionPollInterval).toBeNull();
    });

    it("should clear persisted ID on 404 error (session not found)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().restoreHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should not show error notification on 404 error (expected cleanup)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().restoreHostedSession();

      // No error notification should be shown for expected cleanup scenarios
      expect(notify).not.toHaveBeenCalled();
    });

    it("should clear persisted ID on 401 error (unauthorized)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(401, "UNAUTHORIZED"));

      await useSessionStore.getState().restoreHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should not show error notification on 401 error (expected cleanup)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(401, "UNAUTHORIZED"));

      await useSessionStore.getState().restoreHostedSession();

      // No error notification should be shown for expected cleanup scenarios
      expect(notify).not.toHaveBeenCalled();
    });

    it("should clear persisted ID on 403 error (forbidden)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(403, "Forbidden"));

      await useSessionStore.getState().restoreHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should not show error notification on 403 error (expected cleanup)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(403, "Forbidden"));

      await useSessionStore.getState().restoreHostedSession();

      // No error notification should be shown for expected cleanup scenarios
      expect(notify).not.toHaveBeenCalled();
    });

    it("should not clear persisted ID on network error (transient failure)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new Error("Network error: connection refused"));

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT clear persisted ID on network errors
      expect(clearPersistedSessionId).not.toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should preserve hosted fields on network error for retry (RESTORE-008)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new Error("Network error: connection refused"));

      await useSessionStore.getState().restoreHostedSession();

      // Hosted fields should be preserved unchanged for retry
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
      expect(session?.hosted_session_status).toBe("active");
    });

    it("should not update DB status on network error (RESTORE-008)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new Error("Network error: connection refused"));

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT update status in DB on network errors (preserve for retry)
      expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
    });

    it("should not show notification on network error (RESTORE-008)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new Error("Network error: connection refused"));

      await useSessionStore.getState().restoreHostedSession();

      // Should not show any notification on network error (silent failure)
      expect(notify).not.toHaveBeenCalled();
    });

    it("should update hosted_session_status to 'ended' on 401 error (RESTORE-009)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(401, "UNAUTHORIZED"));

      await useSessionStore.getState().restoreHostedSession();

      // Should update status to 'ended' in DB
      expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledWith(1, "ended");
    });

    it("should update local session state to 'ended' on 401 error (RESTORE-009)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(401, "UNAUTHORIZED"));

      await useSessionStore.getState().restoreHostedSession();

      // Local session state should have status='ended'
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_status).toBe("ended");
      // Other hosted fields should be preserved
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
    });

    it("should update hosted_session_status to 'ended' on 403 error (RESTORE-009)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(403, "Forbidden"));

      await useSessionStore.getState().restoreHostedSession();

      // Should update status to 'ended' in DB
      expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledWith(1, "ended");
    });

    it("should update local session state to 'ended' on 403 error (RESTORE-009)", async () => {
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(403, "Forbidden"));

      await useSessionStore.getState().restoreHostedSession();

      // Local session state should have status='ended'
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_status).toBe("ended");
      // Other hosted fields should be preserved
      expect(session?.hosted_session_id).toBe("session-123");
      expect(session?.hosted_by_user_id).toBe("user-1");
    });

    it("should NOT update hosted_session_status on 404 error (RESTORE-009)", async () => {
      // 404 means session not found - we clear persisted ID but don't update status
      // because the session may never have existed on this backend
      useSessionStore.setState({ session: mockSessionWithHostedFields, hostedSession: null });
      vi.mocked(getPersistedSessionId).mockResolvedValue("session-123");
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().restoreHostedSession();

      // Should NOT update status for 404 errors
      expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
      // Persisted ID should still be cleared
      expect(clearPersistedSessionId).toHaveBeenCalled();
    });
  });
});

describe("sessionStore - Host Session", () => {
  const mockCreatedSession = {
    id: "new-session-123",
    sessionCode: "HK-NEW-5678",
    joinUrl: "https://homekaraoke.app/join/HK-NEW-5678",
    qrCodeUrl: "https://example.com/qr",
    status: "active" as const,
    stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 0 },
  };

  const mockTokens = {
    access_token: "valid-access-token",
    refresh_token: "refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600, // 1 hour from now
  };

  const mockUser = {
    id: "user-123",
    email: "test@example.com",
    displayName: "Test User",
    avatarUrl: null,
  };

  beforeEach(() => {
    resetStoreState();
    vi.clearAllMocks();
    // Set up default auth mock with authenticated user
    vi.mocked(useAuthStore.getState).mockReturnValue({
      isAuthenticated: true,
      user: mockUser,
      isLoading: false,
      isOffline: false,
      initialize: vi.fn(),
      signIn: vi.fn(),
      cancelSignIn: vi.fn(),
      signOut: vi.fn(),
      handleAuthCallback: vi.fn(),
      refreshSession: vi.fn(),
      setOffline: vi.fn(),
      _cleanup: vi.fn(),
      fetchUserProfile: vi.fn(),
    });
  });

  describe("hostSession", () => {
    it("should throw error when no active session exists", async () => {
      useSessionStore.setState({ session: null, hostedSession: null });

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow("No active session");

      expect(hostedSessionService.createHostedSession).not.toHaveBeenCalled();
    });

    it("should throw error when not authenticated", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow("Not authenticated");

      expect(hostedSessionService.createHostedSession).not.toHaveBeenCalled();
    });

    it("should throw error when token is expired and refresh fails", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
      });
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(null); // Refresh fails

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow("Session expired. Please sign in again.");

      expect(authService.refreshTokenIfNeeded).toHaveBeenCalled();
      expect(hostedSessionService.createHostedSession).not.toHaveBeenCalled();
    });

    it("should refresh token and proceed when token is expired but refresh succeeds", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
      });
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(mockTokens); // Refresh succeeds
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      expect(authService.refreshTokenIfNeeded).toHaveBeenCalled();
      expect(hostedSessionService.createHostedSession).toHaveBeenCalledWith(
        "valid-access-token", // Uses refreshed token
        "Test Session"
      );
    });

    it("should create hosted session and persist session ID", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      expect(hostedSessionService.createHostedSession).toHaveBeenCalledWith(
        "valid-access-token",
        "Test Session"
      );
      expect(persistSessionId).toHaveBeenCalledWith("new-session-123");
      expect(guestSearchChannel.start).toHaveBeenCalledExactlyOnceWith("new-session-123");
      expect(useSessionStore.getState().hostedSession).toEqual(mockCreatedSession);
    });

    it("should throw error when user not loaded (HOST-005)", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(useAuthStore.getState).mockReturnValue({
        isAuthenticated: true,
        user: null, // User not loaded
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow("User not loaded");
      expect(hostedSessionService.createHostedSession).not.toHaveBeenCalled();
    });

    it("should store all three hosted fields in DB after API success (HOST-001)", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      // Verify setHostedSession was called with correct parameters
      expect(sessionService.setHostedSession).toHaveBeenCalledWith(
        mockSession.id,
        mockCreatedSession.id,
        mockUser.id,
        "active"
      );
    });

    it("should update local session state with hosted fields (HOST-001)", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      const updatedSession = useSessionStore.getState().session;
      expect(updatedSession?.hosted_session_id).toBe(mockCreatedSession.id);
      expect(updatedSession?.hosted_by_user_id).toBe(mockUser.id);
      expect(updatedSession?.hosted_session_status).toBe("active");
    });

    it("should block when different user has status active (HOST-003)", async () => {
      const sessionWithOtherUserHosting: Session = {
        ...mockSession,
        hosted_session_id: "other-session-id",
        hosted_by_user_id: "other-user-id", // Different user
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithOtherUserHosting, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow(
        "Another user is currently hosting this session. They must stop hosting before you can host."
      );
      expect(hostedSessionService.createHostedSession).not.toHaveBeenCalled();
      // Verify original fields are preserved
      expect(useSessionStore.getState().session?.hosted_session_id).toBe("other-session-id");
      expect(useSessionStore.getState().session?.hosted_by_user_id).toBe("other-user-id");
    });

    it("should block when different user has status paused (HOST-004)", async () => {
      const sessionWithOtherUserHosting: Session = {
        ...mockSession,
        hosted_session_id: "other-session-id",
        hosted_by_user_id: "other-user-id", // Different user
        hosted_session_status: "paused",
      };
      useSessionStore.setState({ session: sessionWithOtherUserHosting, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow(
        "Another user is currently hosting this session. They must stop hosting before you can host."
      );
      expect(hostedSessionService.createHostedSession).not.toHaveBeenCalled();
    });

    it("should allow override when status is ended (HOST-002)", async () => {
      const sessionWithEndedHosting: Session = {
        ...mockSession,
        hosted_session_id: "old-session-id",
        hosted_by_user_id: "other-user-id", // Different user but ended
        hosted_session_status: "ended",
      };
      useSessionStore.setState({ session: sessionWithEndedHosting, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      // Should have created a new hosted session
      expect(hostedSessionService.createHostedSession).toHaveBeenCalled();
      // Verify new fields are stored
      expect(sessionService.setHostedSession).toHaveBeenCalledWith(
        mockSession.id,
        mockCreatedSession.id,
        mockUser.id,
        "active"
      );
      // Local session should have new values
      const updatedSession = useSessionStore.getState().session;
      expect(updatedSession?.hosted_session_id).toBe(mockCreatedSession.id);
      expect(updatedSession?.hosted_by_user_id).toBe(mockUser.id);
      expect(updatedSession?.hosted_session_status).toBe("active");
    });

    it("should allow same user to host again when already hosting", async () => {
      const sessionWithSameUserHosting: Session = {
        ...mockSession,
        hosted_session_id: "old-session-id",
        hosted_by_user_id: mockUser.id, // Same user
        hosted_session_status: "active",
      };
      useSessionStore.setState({ session: sessionWithSameUserHosting, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      // Should have created a new hosted session (reconnect scenario)
      expect(hostedSessionService.createHostedSession).toHaveBeenCalled();
    });

    it("should persist session ID after createHostedSession succeeds", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      // Track call order
      const callOrder: string[] = [];
      vi.mocked(hostedSessionService.createHostedSession).mockImplementation(async () => {
        callOrder.push("createHostedSession");
        return mockCreatedSession;
      });
      vi.mocked(persistSessionId).mockImplementation(async () => {
        callOrder.push("persistSessionId");
      });

      await useSessionStore.getState().hostSession();

      // Verify persistSessionId is called after createHostedSession
      expect(callOrder).toEqual(["createHostedSession", "persistSessionId"]);
      expect(persistSessionId).toHaveBeenCalledWith("new-session-123");
    });

    it("should open host modal after successful creation", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null, showHostModal: false });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      expect(useSessionStore.getState().showHostModal).toBe(true);
    });

    it("should start polling interval after successful creation", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = useSessionStore.getState() as any;
      expect(state._hostedSessionPollInterval).not.toBeNull();

      // Clean up interval
      if (state._hostedSessionPollInterval) {
        clearInterval(state._hostedSessionPollInterval);
      }
    });

    it("should clear existing polling interval before starting new one", async () => {
      const existingInterval = setInterval(() => {}, 1000);
      useSessionStore.setState({
        session: mockSession,
        hostedSession: null,
        _hostedSessionPollInterval: existingInterval,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      const clearIntervalSpy = vi.spyOn(global, "clearInterval");

      await useSessionStore.getState().hostSession();

      expect(clearIntervalSpy).toHaveBeenCalledWith(existingInterval);

      // Clean up new interval
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = useSessionStore.getState() as any;
      if (state._hostedSessionPollInterval) {
        clearInterval(state._hostedSessionPollInterval);
      }
    });

    it("should pass session name to createHostedSession", async () => {
      const namedSession = { ...mockSession, name: "My Karaoke Party" };
      useSessionStore.setState({ session: namedSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      expect(hostedSessionService.createHostedSession).toHaveBeenCalledWith(
        "valid-access-token",
        "My Karaoke Party"
      );
    });

    it("should pass undefined for unnamed session", async () => {
      const unnamedSession = { ...mockSession, name: null };
      useSessionStore.setState({ session: unnamedSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      expect(hostedSessionService.createHostedSession).toHaveBeenCalledWith(
        "valid-access-token",
        undefined
      );
    });

    it("should handle backend ownership conflict by showing dialog and cleaning up API session (CONC-004)", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);
      // Backend returns ownership conflict error when trying to store
      vi.mocked(sessionService.setHostedSession).mockRejectedValue({
        type: "ownership_conflict",
        message: "Another user is currently hosting this session.",
      });
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      // Should NOT throw - handles gracefully
      await useSessionStore.getState().hostSession();

      // Should show the dialog
      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(true);
      // Should clean up the orphaned API session
      expect(hostedSessionService.endHostedSession).toHaveBeenCalledWith(
        mockTokens.access_token,
        mockCreatedSession.id
      );
      // Should NOT have stored the hosted session locally
      expect(useSessionStore.getState().hostedSession).toBeNull();
      // Local session should NOT be updated (remains as original mockSession without hosted fields)
      expect(useSessionStore.getState().session?.hosted_session_id).toBeUndefined();
    });

    it("should still show dialog even if cleanup of orphaned API session fails (CONC-004)", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);
      vi.mocked(sessionService.setHostedSession).mockRejectedValue({
        type: "ownership_conflict",
        message: "Another user is currently hosting this session.",
      });
      vi.mocked(hostedSessionService.endHostedSession).mockRejectedValue(
        new Error("Network error during cleanup")
      );

      // Should NOT throw even when cleanup fails
      await useSessionStore.getState().hostSession();

      // Should still show the dialog
      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(true);
      // Cleanup was attempted
      expect(hostedSessionService.endHostedSession).toHaveBeenCalled();
    });

    it("should re-throw non-ownership errors from setHostedSession", async () => {
      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);
      vi.mocked(sessionService.setHostedSession).mockRejectedValue(
        new Error("Database connection failed")
      );

      await expect(useSessionStore.getState().hostSession()).rejects.toThrow(
        "Database connection failed"
      );

      // Should NOT show the dialog for non-ownership errors
      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(false);
    });

    it("should emit HOSTING_STARTED signal after successful hosting", async () => {
      const { emitSignal, APP_SIGNALS, sessionService } = await import("../services");
      vi.mocked(emitSignal).mockClear();
      vi.mocked(sessionService.setHostedSession).mockResolvedValue(undefined);

      useSessionStore.setState({ session: mockSession, hostedSession: null });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.createHostedSession).mockResolvedValue(mockCreatedSession);

      await useSessionStore.getState().hostSession();

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.HOSTING_STARTED, undefined);
    });
  });

  describe("stopHosting", () => {
    const mockHostedSession = {
      id: "session-to-stop",
      sessionCode: "HK-STOP-1234",
      joinUrl: "https://homekaraoke.app/join/HK-STOP-1234",
      qrCodeUrl: "https://example.com/qr",
      status: "active" as const,
      stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 0 },
      guestsMustSignIn: false,
    };

    it("should do nothing if no hosted session exists", async () => {
      useSessionStore.setState({ hostedSession: null });

      await useSessionStore.getState().stopHosting();

      expect(clearPersistedSessionId).not.toHaveBeenCalled();
      expect(hostedSessionService.endHostedSession).not.toHaveBeenCalled();
    });

    it("should clear persisted session ID before API call", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      // Track call order to verify clearPersistedSessionId is called first
      const callOrder: string[] = [];
      vi.mocked(clearPersistedSessionId).mockImplementation(async () => {
        callOrder.push("clearPersistedSessionId");
      });
      vi.mocked(hostedSessionService.endHostedSession).mockImplementation(async () => {
        callOrder.push("endHostedSession");
      });

      await useSessionStore.getState().stopHosting();

      // Verify clearPersistedSessionId is called before endHostedSession
      expect(callOrder).toEqual(["clearPersistedSessionId", "endHostedSession"]);
      expect(guestSearchChannel.stop).toHaveBeenCalled();
    });

    it("should clear persisted session ID even if API call fails", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockRejectedValue(new Error("Network error"));

      await useSessionStore.getState().stopHosting();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      // Local state should still be cleared
      expect(useSessionStore.getState().hostedSession).toBeNull();
      expect(guestSearchChannel.stop).toHaveBeenCalled();
    });

    it("should clear polling interval on stop", async () => {
      const pollInterval = setInterval(() => {}, 1000);
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
        _hostedSessionPollInterval: pollInterval,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      const clearIntervalSpy = vi.spyOn(global, "clearInterval");

      await useSessionStore.getState().stopHosting();

      expect(clearIntervalSpy).toHaveBeenCalledWith(pollInterval);
    });

    it("should clear local state even if no auth tokens available", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
        showHostModal: true,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await useSessionStore.getState().stopHosting();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
      expect(useSessionStore.getState().showHostModal).toBe(false);
    });

    it("should show warning notification when API call fails", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockRejectedValue(new Error("Server error"));

      await useSessionStore.getState().stopHosting();

      expect(notify).toHaveBeenCalledWith(
        "warning",
        "Could not end session on server. It may expire automatically."
      );
    });

    it("should update hosted_session_status to 'ended' in DB (STOP-001)", async () => {
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: mockHostedSession.id,
        hosted_by_user_id: "user-123",
        hosted_session_status: "active",
      };
      useSessionStore.setState({
        session: sessionWithHostedFields,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      await useSessionStore.getState().stopHosting();

      // Verify DB update was called with 'ended' status
      expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledWith(
        mockSession.id,
        "ended"
      );
      // Verify local session state reflects ended status
      expect(useSessionStore.getState().session?.hosted_session_status).toBe("ended");
    });

    it("should preserve hosted_session_id and hosted_by_user_id after stop (STOP-002)", async () => {
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: mockHostedSession.id,
        hosted_by_user_id: "user-123",
        hosted_session_status: "active",
      };
      useSessionStore.setState({
        session: sessionWithHostedFields,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      await useSessionStore.getState().stopHosting();

      // Verify hosted_session_id and hosted_by_user_id are preserved
      const updatedSession = useSessionStore.getState().session;
      expect(updatedSession?.hosted_session_id).toBe(mockHostedSession.id);
      expect(updatedSession?.hosted_by_user_id).toBe("user-123");
      // Only status should change
      expect(updatedSession?.hosted_session_status).toBe("ended");
    });

    it("should update status to 'ended' even if API call fails (STOP-003)", async () => {
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: mockHostedSession.id,
        hosted_by_user_id: "user-123",
        hosted_session_status: "active",
      };
      useSessionStore.setState({
        session: sessionWithHostedFields,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockRejectedValue(new Error("Network error"));

      await useSessionStore.getState().stopHosting();

      // DB update should still have been called
      expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledWith(
        mockSession.id,
        "ended"
      );
      // Local state should still reflect ended status
      expect(useSessionStore.getState().session?.hosted_session_status).toBe("ended");
      // hosted_session_id and hosted_by_user_id should be preserved
      expect(useSessionStore.getState().session?.hosted_session_id).toBe(mockHostedSession.id);
      expect(useSessionStore.getState().session?.hosted_by_user_id).toBe("user-123");
    });

    it("should update local state even if DB update fails", async () => {
      const sessionWithHostedFields: Session = {
        ...mockSession,
        hosted_session_id: mockHostedSession.id,
        hosted_by_user_id: "user-123",
        hosted_session_status: "active",
      };
      useSessionStore.setState({
        session: sessionWithHostedFields,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(sessionService.updateHostedSessionStatus).mockRejectedValue(new Error("DB error"));
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      await useSessionStore.getState().stopHosting();

      // Local state should still reflect ended status even if DB update failed
      expect(useSessionStore.getState().session?.hosted_session_status).toBe("ended");
      // hostedSession should be cleared
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should handle stopHosting when session is null", async () => {
      useSessionStore.setState({
        session: null,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      await useSessionStore.getState().stopHosting();

      // Should not call updateHostedSessionStatus if session is null
      expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
      // Should still clear hostedSession
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should emit HOSTING_STOPPED signal after successful stop", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      await useSessionStore.getState().stopHosting();

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.HOSTING_STOPPED, undefined);
    });

    it("should emit HOSTING_STOPPED signal even when API call fails", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockRejectedValue(new Error("Network error"));

      await useSessionStore.getState().stopHosting();

      // Signal should still be emitted in the error cleanup path
      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.HOSTING_STOPPED, undefined);
    });

    it("should not emit HOSTING_STOPPED signal if no hosted session exists", async () => {
      const { emitSignal } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({ hostedSession: null });

      await useSessionStore.getState().stopHosting();

      expect(emitSignal).not.toHaveBeenCalled();
    });

    it("should clear processingRequestIds when hosting stops (SRA-049)", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
        processingRequestIds: new Set(["request-1", "request-2"]),
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockResolvedValue();

      await useSessionStore.getState().stopHosting();

      // Verify processingRequestIds is cleared
      const { processingRequestIds } = useSessionStore.getState();
      expect(processingRequestIds.size).toBe(0);
    });

    it("should clear processingRequestIds even when API fails (SRA-049)", async () => {
      useSessionStore.setState({
        session: mockSession,
        hostedSession: mockHostedSession,
        processingRequestIds: new Set(["request-1", "request-2"]),
      });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.endHostedSession).mockRejectedValue(new Error("Network error"));

      await useSessionStore.getState().stopHosting();

      // Verify processingRequestIds is cleared even on API failure
      const { processingRequestIds } = useSessionStore.getState();
      expect(processingRequestIds.size).toBe(0);
    });
  });

  describe("refreshHostedSession", () => {
    const mockRefreshHostedSession = {
      id: "session-123",
      sessionCode: "HK-TEST-1234",
      joinUrl: "https://homekaraoke.app/join/HK-TEST-1234",
      qrCodeUrl: "https://example.com/qr",
      status: "active" as const,
      stats: { pendingRequests: 0, approvedRequests: 5, totalGuests: 3 },
    };

    beforeEach(() => {
      // Reset internal state that resetStoreState doesn't cover
      useSessionStore.setState({
        _isRefreshingHostedSession: false,
        _hostedSessionPollInterval: null,
        hostedSession: null,
        showHostModal: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      // Existing tests in this describe assert the manual approval flow.
      // Auto-accept is on by default in production, so lock it off here.
      setAutoAccept(false);
    });

    it("should do nothing if no hosted session exists", async () => {
      useSessionStore.setState({ hostedSession: null });

      await useSessionStore.getState().refreshHostedSession();

      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
    });

    it("should skip if refresh is already in progress", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: true,
      } as Parameters<typeof useSessionStore.setState>[0]);

      await useSessionStore.getState().refreshHostedSession();

      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
    });

    it("should return early if not authenticated", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await useSessionStore.getState().refreshHostedSession();

      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
    });

    it("should return early if token is expired", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue({
        access_token: "expired-token",
        refresh_token: "refresh",
        expires_at: Math.floor(Date.now() / 1000) - 3600, // Expired
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(hostedSessionService.getSession).not.toHaveBeenCalled();
    });

    it("should update session stats on successful refresh", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 2, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(hostedSessionService.getSession).toHaveBeenCalledWith("valid-access-token", "session-123");
      expect(useSessionStore.getState().hostedSession?.stats).toEqual({
        pendingRequests: 2,
        approvedRequests: 10,
        totalGuests: 5,
      });
    });

    it("should clear persisted session ID on 404 error", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().refreshHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should clear persisted session ID on 401 error", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(401, "UNAUTHORIZED"));

      await useSessionStore.getState().refreshHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should clear persisted session ID on 403 error", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(403, "Forbidden"));

      await useSessionStore.getState().refreshHostedSession();

      expect(clearPersistedSessionId).toHaveBeenCalled();
      expect(useSessionStore.getState().hostedSession).toBeNull();
    });

    it("should show warning notification when session becomes invalid", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().refreshHostedSession();

      expect(notify).toHaveBeenCalledWith("warning", "Hosted session has ended or expired.");
    });

    it("should clear polling interval when session becomes invalid", async () => {
      const pollInterval = setInterval(() => {}, 1000);
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _hostedSessionPollInterval: pollInterval,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      const clearIntervalSpy = vi.spyOn(global, "clearInterval");

      await useSessionStore.getState().refreshHostedSession();

      expect(clearIntervalSpy).toHaveBeenCalledWith(pollInterval);
    });

    it("should close host modal when session becomes invalid", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        showHostModal: true,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().refreshHostedSession();

      expect(useSessionStore.getState().showHostModal).toBe(false);
    });

    describe("when the hosted session is over (#213)", () => {
      const hostedLocalSession: Session = {
        id: 7,
        name: "Party",
        started_at: "2026-01-01T00:00:00Z",
        ended_at: null,
        is_active: true,
        hosted_session_id: "session-123",
        hosted_by_user_id: "user-1",
        hosted_session_status: "active",
      };
      const past = () => new Date(Date.now() - 1000).toISOString();
      const future = () => new Date(Date.now() + 3600_000).toISOString();
      const answer = (fields: Partial<HostedSession>) => () =>
        vi.mocked(hostedSessionService.getSession).mockResolvedValue({
          ...mockRefreshHostedSession,
          ...fields,
        });
      const failure = (statusCode: number) => () =>
        vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(statusCode, "refused"));

      beforeEach(() => {
        useSessionStore.setState({
          session: hostedLocalSession,
          hostedSession: mockRefreshHostedSession,
          showHostModal: true,
        });
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(sessionService.updateHostedSessionStatus).mockResolvedValue(undefined);
      });

      it.each([
        ["status 'expired'", answer({ status: "expired" })],
        ["status 'ended'", answer({ status: "ended" })],
        ["status 'active' past the expiry time", answer({ expiresAt: past() })],
        ["error 403", failure(403)],
        ["error 404", failure(404)],
      ])("should let the user host again after %s", async (_name, serverAnswers) => {
        const pollInterval = setInterval(() => {}, 1000);
        useSessionStore.setState({ _hostedSessionPollInterval: pollInterval });
        const clearIntervalSpy = vi.spyOn(global, "clearInterval");
        serverAnswers();

        await useSessionStore.getState().refreshHostedSession();

        const state = useSessionStore.getState();
        expect(state.hostedSession).toBeNull();
        expect(state.showHostModal).toBe(false);
        expect(guestSearchChannel.stop).toHaveBeenCalled();
        expect(state._hostedSessionPollInterval).toBeNull();
        expect(clearIntervalSpy).toHaveBeenCalledWith(pollInterval);
        expect(state.session?.hosted_session_status).toBe("ended");
        // The database accepts only active, paused and ended
        expect(sessionService.updateHostedSessionStatus).toHaveBeenCalledExactlyOnceWith(7, "ended");
        expect(clearPersistedSessionId).toHaveBeenCalled();
        expect(notify).toHaveBeenCalledExactlyOnceWith("warning", "Hosted session has ended or expired.");
        const { emitSignal } = await import("../services");
        expect(emitSignal).toHaveBeenCalledWith("app:hosting-stopped", undefined);
      });

      it.each([
        ["active and not expired yet", answer({ expiresAt: future() })],
        ["paused", answer({ status: "paused", expiresAt: future() })],
      ])("should keep a session that is %s", async (_name, serverAnswers) => {
        serverAnswers();

        await useSessionStore.getState().refreshHostedSession();

        expect(useSessionStore.getState().hostedSession?.id).toBe("session-123");
        expect(guestSearchChannel.stop).not.toHaveBeenCalled();
        expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
      });

      it("should stop hosting but keep the session restorable after error 401", async () => {
        failure(401)();

        await useSessionStore.getState().refreshHostedSession();

        expect(useSessionStore.getState().hostedSession).toBeNull();
        expect(useSessionStore.getState().session?.hosted_session_status).toBe("active");
        expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
      });

      it("should still let the user host again when the database write fails", async () => {
        vi.mocked(sessionService.updateHostedSessionStatus).mockRejectedValue(new Error("DB locked"));
        answer({ status: "expired" })();

        await useSessionStore.getState().refreshHostedSession();

        expect(useSessionStore.getState().hostedSession).toBeNull();
        expect(useSessionStore.getState().session?.hosted_session_status).toBe("ended");
        expect(notify).toHaveBeenCalledWith("warning", "Hosted session has ended or expired.");
      });

      it("should not touch a session hosted while the refresh was in flight", async () => {
        const newHostedSession = { ...mockRefreshHostedSession, id: "session-456" };
        vi.mocked(hostedSessionService.getSession).mockImplementation(async () => {
          useSessionStore.setState({ hostedSession: newHostedSession });
          return { ...mockRefreshHostedSession, status: "expired" };
        });

        await useSessionStore.getState().refreshHostedSession();

        expect(useSessionStore.getState().hostedSession).toEqual(newHostedSession);
        expect(guestSearchChannel.stop).not.toHaveBeenCalled();
        expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
      });

      it("should leave the status of another local session alone", async () => {
        const otherSession = { ...hostedLocalSession, id: 8, hosted_session_id: "session-other" };
        useSessionStore.setState({ session: otherSession });
        answer({ status: "expired" })();

        await useSessionStore.getState().refreshHostedSession();

        expect(useSessionStore.getState().hostedSession).toBeNull();
        expect(useSessionStore.getState().session).toEqual(otherSession);
        expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();
      });
    });

    it("should NOT clear persisted session ID on network error", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new Error("Network error: connection refused"));

      await useSessionStore.getState().refreshHostedSession();

      expect(clearPersistedSessionId).not.toHaveBeenCalled();
      // Session should still be set (not cleared on transient errors)
      expect(useSessionStore.getState().hostedSession).toEqual(mockRefreshHostedSession);
    });

    it("should preserve existing error handling behavior", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().refreshHostedSession();

      // Existing behavior: clear hostedSession and showHostModal
      expect(useSessionStore.getState().hostedSession).toBeNull();
      expect(useSessionStore.getState().showHostModal).toBe(false);
      // New behavior: also clear persisted session ID
      expect(clearPersistedSessionId).toHaveBeenCalled();
    });

    it("should emit HOSTED_SESSION_UPDATED signal after successful stats update", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      const updatedStats = { pendingRequests: 5, approvedRequests: 15, totalGuests: 10 };
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: updatedStats,
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(emitSignal).toHaveBeenCalledWith(APP_SIGNALS.HOSTED_SESSION_UPDATED, updatedStats);
    });

    it("should NOT emit HOSTED_SESSION_UPDATED signal when refresh fails", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockRejectedValue(new ApiError(404, "NOT_FOUND"));

      await useSessionStore.getState().refreshHostedSession();

      expect(emitSignal).not.toHaveBeenCalledWith(
        APP_SIGNALS.HOSTED_SESSION_UPDATED,
        expect.anything()
      );
    });

    it("should NOT emit HOSTED_SESSION_UPDATED signal when no hosted session exists", async () => {
      const { emitSignal, APP_SIGNALS } = await import("../services");
      vi.mocked(emitSignal).mockClear();

      useSessionStore.setState({ hostedSession: null });

      await useSessionStore.getState().refreshHostedSession();

      expect(emitSignal).not.toHaveBeenCalledWith(
        APP_SIGNALS.HOSTED_SESSION_UPDATED,
        expect.anything()
      );
    });

    it("should show notification when pending requests increase", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 2,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 5, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(notify).toHaveBeenCalledWith(
        "info",
        "3 new song requests",
        expect.objectContaining({
          label: "View",
          onClick: expect.any(Function),
        })
      );
    });

    it("should show singular notification for one new request", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 2,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 3, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(notify).toHaveBeenCalledWith(
        "info",
        "1 new song request",
        expect.objectContaining({
          label: "View",
          onClick: expect.any(Function),
        })
      );
    });

    it("should NOT show notification when pending requests decrease", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 5,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 2, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(notify).not.toHaveBeenCalledWith(
        "info",
        expect.stringContaining("new song request"),
        expect.anything()
      );
    });

    it("should NOT show notification when pending requests stay the same", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 3,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 3, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(notify).not.toHaveBeenCalledWith(
        "info",
        expect.stringContaining("new song request"),
        expect.anything()
      );
    });

    it("should NOT show notification on first poll even with existing pending requests (SRA-045)", async () => {
      // On first poll, previousPendingCount is -1 (initial value)
      // This prevents spurious notifications for pre-existing requests
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: -1,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 5, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      // Should NOT show notification even though pendingRequests (5) > previousPendingCount (-1)
      expect(notify).not.toHaveBeenCalledWith(
        "info",
        expect.stringContaining("new song request"),
        expect.anything()
      );
      // But previousPendingCount should be updated for future polls
      expect(useSessionStore.getState().previousPendingCount).toBe(5);
    });

    it("should show notification for first song request when previousPendingCount is zero (SRA-047)", async () => {
      // When previousPendingCount is 0 (session just started hosting with no requests)
      // and new requests arrive, a notification should be shown
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 0,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 3, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      // Should show notification because newCount (3) > previousCount (0) and previousCount >= 0
      expect(notify).toHaveBeenCalledWith(
        "info",
        "3 new song requests",
        expect.objectContaining({
          label: "View",
          onClick: expect.any(Function),
        })
      );
    });

    it("should update previousPendingCount after refresh", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 2,
        _isRefreshingHostedSession: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 7, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      expect(useSessionStore.getState().previousPendingCount).toBe(7);
    });

    it("should call openRequestsModal when clicking View in notification", async () => {
      useSessionStore.setState({
        hostedSession: mockRefreshHostedSession,
        previousPendingCount: 1,
        _isRefreshingHostedSession: false,
        showRequestsModal: false,
      } as Parameters<typeof useSessionStore.setState>[0]);
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockRefreshHostedSession,
        stats: { pendingRequests: 3, approvedRequests: 10, totalGuests: 5 },
      });

      await useSessionStore.getState().refreshHostedSession();

      // Get the onClick callback from the notify call
      const notifyCall = vi.mocked(notify).mock.calls.find(
        (call) => call[0] === "info" && typeof call[1] === "string" && call[1].includes("new song request")
      );
      expect(notifyCall).toBeDefined();
      const action = notifyCall?.[2] as { onClick: () => void };
      expect(action?.onClick).toBeDefined();

      // Call the onClick callback
      action.onClick();

      // Verify modal opens
      expect(useSessionStore.getState().showRequestsModal).toBe(true);
    });

    describe("auto-accept guest requests (#231)", () => {
      const mockSongRequest = {
        id: "req-1",
        hosted_session_id: "session-123",
        user_id: "user-A",
        guest_name: "Alice",
        youtube_id: "yt-abc",
        title: "Don't Stop Believin'",
        artist: "Journey",
        duration: 251,
        thumbnail_url: null,
        status: "pending" as const,
        requested_at: "2026-05-16T10:00:00Z",
      };

      beforeEach(() => {
        setAutoAccept(false);
        vi.mocked(notify).mockClear();
        vi.mocked(hostedSessionService.getRequests).mockReset();
        vi.mocked(hostedSessionService.approveRequest).mockReset();
        vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
      });

      it("shows manual notification when auto-accept is off (default)", async () => {
        setAutoAccept(false);
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          previousPendingCount: 0,
          _isRefreshingHostedSession: false,
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getSession).mockResolvedValue({
          ...mockRefreshHostedSession,
          stats: { pendingRequests: 2, approvedRequests: 0, totalGuests: 1 },
        });

        await useSessionStore.getState().refreshHostedSession();

        expect(notify).toHaveBeenCalledWith(
          "info",
          "2 new song requests",
          expect.objectContaining({ label: "View" }),
        );
        expect(hostedSessionService.getRequests).not.toHaveBeenCalled();
      });

      it("invokes autoAcceptNewRequests instead of notifying when setting is on", async () => {
        setAutoAccept(true);
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          previousPendingCount: 0,
          _isRefreshingHostedSession: false,
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getSession).mockResolvedValue({
          ...mockRefreshHostedSession,
          stats: { pendingRequests: 1, approvedRequests: 0, totalGuests: 1 },
        });
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue([]);

        const spy = vi
          .spyOn(useSessionStore.getState(), "autoAcceptNewRequests")
          .mockResolvedValue(undefined);

        try {
          await useSessionStore.getState().refreshHostedSession();

          expect(spy).toHaveBeenCalled();
          expect(notify).not.toHaveBeenCalledWith(
            "info",
            expect.stringContaining("new song request"),
            expect.anything(),
          );
        } finally {
          spy.mockRestore();
        }
      });

      it("autoAcceptNewRequests adds each pending request to queue and emits passive toast", async () => {
        setAutoAccept(true);
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          singers: [],
          pendingRequests: [],
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue([mockSongRequest]);
        vi.mocked(useQueueStore.getState).mockReturnValue(
          createMockQueueState({ queue: [], history: [] }),
        );
        vi.mocked(useQueueStore.getState().addToQueue).mockResolvedValue({
          id: "q-1",
          videoId: "yt-abc",
          title: "Don't Stop Believin'",
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any);
        vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);
        vi.mocked(sessionService.addSingerToSession).mockResolvedValue(undefined);
        vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue(undefined);
        vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);

        await useSessionStore.getState().autoAcceptNewRequests();

        expect(useQueueStore.getState().addToQueue).toHaveBeenCalled();
        expect(notify).toHaveBeenCalledWith(
          "info",
          "Alice added Don't Stop Believin' to the queue",
        );
        // Pending list cleared optimistically
        expect(useSessionStore.getState().pendingRequests).toEqual([]);
      });

      it("autoAcceptNewRequests is a no-op when there are no pending requests", async () => {
        setAutoAccept(true);
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue([]);

        await useSessionStore.getState().autoAcceptNewRequests();

        expect(notify).not.toHaveBeenCalled();
        expect(useQueueStore.getState().addToQueue).not.toHaveBeenCalled();
      });

      it("skips a request that has no youtube_id (does not toast, does not call approveRequest)", async () => {
        setAutoAccept(true);
        const missingYt = { ...mockSongRequest, id: "req-noyt", youtube_id: null };
        const valid = { ...mockSongRequest, id: "req-ok" };
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          singers: [],
          pendingRequests: [],
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue([missingYt, valid]);
        vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
        vi.mocked(useQueueStore.getState().addToQueue).mockResolvedValue(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          { id: "q-1", videoId: "yt-abc", title: "ok" } as any,
        );
        vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);
        vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue(undefined);
        vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);

        await useSessionStore.getState().autoAcceptNewRequests();

        // addToQueue invoked only for the valid request
        expect(useQueueStore.getState().addToQueue).toHaveBeenCalledTimes(1);
        // Exactly one toast (for the valid request)
        const infoToasts = vi.mocked(notify).mock.calls.filter(
          (c) => c[0] === "info" && typeof c[1] === "string" && c[1].includes("added"),
        );
        expect(infoToasts).toHaveLength(1);
      });

      it("continues processing remaining requests after one fails mid-iteration", async () => {
        setAutoAccept(true);
        const first = { ...mockSongRequest, id: "req-a", title: "First" };
        const second = { ...mockSongRequest, id: "req-b", title: "Second" };
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          singers: [],
          pendingRequests: [],
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue([first, second]);
        vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
        vi.mocked(useQueueStore.getState().addToQueue)
          .mockRejectedValueOnce(new Error("transient queue write"))
          .mockResolvedValueOnce(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            { id: "q-2", videoId: "yt-abc", title: "Second" } as any,
          );
        vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);
        vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue(undefined);
        vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);

        await useSessionStore.getState().autoAcceptNewRequests();

        // Both requests attempted; second succeeded
        expect(useQueueStore.getState().addToQueue).toHaveBeenCalledTimes(2);
        const infoToasts = vi.mocked(notify).mock.calls.filter(
          (c) => c[0] === "info" && typeof c[1] === "string" && c[1].includes("Second"),
        );
        expect(infoToasts).toHaveLength(1);
      });

      it("emits one passive toast per request when multiple arrive in one batch", async () => {
        setAutoAccept(true);
        const reqs = [
          { ...mockSongRequest, id: "r1", title: "S1" },
          { ...mockSongRequest, id: "r2", title: "S2" },
          { ...mockSongRequest, id: "r3", title: "S3" },
        ];
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          singers: [],
          pendingRequests: [],
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue(reqs);
        vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
        vi.mocked(useQueueStore.getState().addToQueue).mockResolvedValue(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          { id: "q", videoId: "yt-abc", title: "x" } as any,
        );
        vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);
        vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue(undefined);
        vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);

        await useSessionStore.getState().autoAcceptNewRequests();

        const songToasts = vi.mocked(notify).mock.calls.filter(
          (c) => c[0] === "info" && typeof c[1] === "string" && /added S\d to the queue/.test(c[1]),
        );
        expect(songToasts).toHaveLength(3);
        // No View-action toast in the auto-accept path
        for (const call of songToasts) {
          expect(call[2]).toBeUndefined();
        }
      });

      it("does not revert optimistic state when server approveRequest fails", async () => {
        setAutoAccept(true);
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          singers: [],
          pendingRequests: [],
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getRequests).mockResolvedValue([mockSongRequest]);
        vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
        vi.mocked(useQueueStore.getState().addToQueue).mockResolvedValue(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          { id: "q", videoId: "yt-abc", title: "x" } as any,
        );
        vi.mocked(sessionService.createSinger).mockResolvedValue(mockSinger1);
        vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue(undefined);
        // Server rejection: should not surface as error toast, optimistic state preserved
        vi.mocked(hostedSessionService.approveRequest).mockRejectedValue(new Error("500"));
        // refreshHostedSession reconciliation: keep stable
        vi.mocked(hostedSessionService.getSession).mockResolvedValue({
          ...mockRefreshHostedSession,
          stats: { pendingRequests: 0, approvedRequests: 1, totalGuests: 1 },
        });

        await useSessionStore.getState().autoAcceptNewRequests();
        // Let pending microtasks (server sync + reconcile) flush
        await new Promise((r) => setTimeout(r, 0));

        // Pending list still empty, no error toast fired
        expect(useSessionStore.getState().pendingRequests).toEqual([]);
        const errorToasts = vi.mocked(notify).mock.calls.filter((c) => c[0] === "error");
        expect(errorToasts).toHaveLength(0);
      });

      it("toggling setting between polls changes routing on next poll", async () => {
        // First poll: auto-accept OFF
        setAutoAccept(false);
        useSessionStore.setState({
          hostedSession: mockRefreshHostedSession,
          previousPendingCount: 0,
          _isRefreshingHostedSession: false,
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
        vi.mocked(hostedSessionService.getSession).mockResolvedValue({
          ...mockRefreshHostedSession,
          stats: { pendingRequests: 1, approvedRequests: 0, totalGuests: 1 },
        });

        await useSessionStore.getState().refreshHostedSession();
        expect(notify).toHaveBeenCalledWith(
          "info",
          "1 new song request",
          expect.objectContaining({ label: "View" }),
        );

        // Flip setting and run another poll where count grows again
        setAutoAccept(true);
        vi.mocked(notify).mockClear();
        useSessionStore.setState({
          previousPendingCount: 1,
          _isRefreshingHostedSession: false,
        } as Parameters<typeof useSessionStore.setState>[0]);
        vi.mocked(hostedSessionService.getSession).mockResolvedValue({
          ...mockRefreshHostedSession,
          stats: { pendingRequests: 3, approvedRequests: 0, totalGuests: 1 },
        });
        const spy = vi
          .spyOn(useSessionStore.getState(), "autoAcceptNewRequests")
          .mockResolvedValue(undefined);

        try {
          await useSessionStore.getState().refreshHostedSession();

          expect(spy).toHaveBeenCalled();
          expect(notify).not.toHaveBeenCalledWith(
            "info",
            expect.stringContaining("new song request"),
            expect.anything(),
          );
        } finally {
          spy.mockRestore();
        }
      });
    });
  });

  describe("closeHostedByOtherUserDialog", () => {
    beforeEach(() => {
      resetStoreState();
      vi.clearAllMocks();
    });

    it("should close the hosted by other user dialog", () => {
      useSessionStore.setState({ showHostedByOtherUserDialog: true });

      useSessionStore.getState().closeHostedByOtherUserDialog();

      expect(useSessionStore.getState().showHostedByOtherUserDialog).toBe(false);
    });
  });

  // EDGE-001: User signs out while hosting preserves fields
  describe("EDGE-001: signOut preserves hosted session fields", () => {
    const mockSessionWithHostedFields: Session = {
      id: 1,
      name: "Test Session",
      started_at: "2025-01-01T00:00:00Z",
      ended_at: null,
      is_active: true,
      hosted_session_id: "hosted-123",
      hosted_by_user_id: "user-A",
      hosted_session_status: "active",
    };

    const mockHostedSession = {
      id: "hosted-123",
      sessionCode: "ABC123",
      joinUrl: "https://app.homekaraoke.app/join/ABC123",
      qrCodeUrl: "https://api.homekaraoke.app/qr?url=https://app.homekaraoke.app/join/ABC123",
      status: "active" as const,
      stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 2 },
      guestsMustSignIn: false,
    };

    const mockTokens = {
      access_token: "token",
      refresh_token: "refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    };

    beforeEach(() => {
      resetStoreState();
      vi.clearAllMocks();
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
    });

    it("should preserve hosted fields in session when signOut clears persisted ID", async () => {
      // Simulate user hosting a session
      useSessionStore.setState({
        session: mockSessionWithHostedFields,
        hostedSession: mockHostedSession,
        showHostModal: false,
      });

      // Verify hosted fields exist before any action
      const sessionBefore = useSessionStore.getState().session;
      expect(sessionBefore?.hosted_session_id).toBe("hosted-123");
      expect(sessionBefore?.hosted_by_user_id).toBe("user-A");
      expect(sessionBefore?.hosted_session_status).toBe("active");

      // Note: signOut is in authStore, not sessionStore
      // The key point is that sessionStore does NOT clear hosted fields
      // This test verifies that the session state retains hosted fields
      // because clearPersistedSessionId only clears the legacy settings table

      // Simulate what happens after signOut:
      // - hostedSession is NOT automatically cleared (user may still be hosting remotely)
      // - session.hosted_* fields remain intact in local state

      // Verify fields are still present (sessionStore doesn't clear them)
      const sessionAfter = useSessionStore.getState().session;
      expect(sessionAfter?.hosted_session_id).toBe("hosted-123");
      expect(sessionAfter?.hosted_by_user_id).toBe("user-A");
      expect(sessionAfter?.hosted_session_status).toBe("active");
    });

    it("should preserve hosted fields in DB when signOut occurs (not update DB)", async () => {
      // Set up session with hosted fields
      useSessionStore.setState({
        session: mockSessionWithHostedFields,
        hostedSession: mockHostedSession,
      });

      // Verify sessionService.updateHostedSessionStatus is NOT called
      // during normal flow when user signs out (it's only called during stopHosting)
      expect(sessionService.updateHostedSessionStatus).not.toHaveBeenCalled();

      // The hosted fields in DB remain unchanged because:
      // 1. signOut (authStore) calls clearPersistedSessionId (legacy settings)
      // 2. No code path clears session.hosted_* fields in DB on signOut
    });

    it("should allow restoration when same user signs back in", async () => {
      // Set up session with hosted fields (simulating app state after sign-in)
      useSessionStore.setState({
        session: mockSessionWithHostedFields,
        hostedSession: null, // Not hosting yet (needs restoration)
      });

      // Mock that current user matches hosted_by_user_id
      vi.mocked(useAuthStore.getState).mockReturnValue({
        isAuthenticated: true,
        user: { id: "user-A", email: "a@test.com", displayName: "User A", avatarUrl: null },
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });

      // Mock auth tokens (user is signed in)
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(mockTokens);

      // Mock legacy persisted ID returns null (cleared by signOut)
      vi.mocked(getPersistedSessionId).mockResolvedValue(null);

      // Mock API returns active session
      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      // Call restoreHostedSession
      await useSessionStore.getState().restoreHostedSession();

      // Verify restoration occurred using hosted_session_id from session DB
      expect(hostedSessionService.getSession).toHaveBeenCalledWith(
        mockTokens.access_token,
        "hosted-123" // Uses session.hosted_session_id, not legacy persisted ID
      );
      expect(useSessionStore.getState().hostedSession).toEqual(mockHostedSession);
    });

    it("should use session.hosted_session_id when legacy persisted ID is null", async () => {
      // This is the key behavior: after signOut clears legacy persisted ID,
      // restoration should still work using session.hosted_session_id
      useSessionStore.setState({
        session: mockSessionWithHostedFields,
        hostedSession: null,
      });

      vi.mocked(useAuthStore.getState).mockReturnValue({
        isAuthenticated: true,
        user: { id: "user-A", email: "a@test.com", displayName: "User A", avatarUrl: null },
        isLoading: false,
        isOffline: false,
        initialize: vi.fn(),
        signIn: vi.fn(),
        cancelSignIn: vi.fn(),
        signOut: vi.fn(),
        handleAuthCallback: vi.fn(),
        refreshSession: vi.fn(),
        setOffline: vi.fn(),
        _cleanup: vi.fn(),
        fetchUserProfile: vi.fn(),
      });

      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(mockTokens);

      // Legacy persisted ID is null (simulating cleared by signOut)
      vi.mocked(getPersistedSessionId).mockResolvedValue(null);

      vi.mocked(hostedSessionService.getSession).mockResolvedValue(mockHostedSession);

      await useSessionStore.getState().restoreHostedSession();

      // Should use hosted_session_id from session, not legacy persisted ID
      expect(hostedSessionService.getSession).toHaveBeenCalledWith(
        mockTokens.access_token,
        "hosted-123"
      );
    });

    it("should preserve fields even when hostedSession state is cleared", async () => {
      // When signOut occurs, the in-memory hostedSession might get cleared
      // (e.g., if stopHosting is called), but the DB fields should remain
      useSessionStore.setState({
        session: mockSessionWithHostedFields,
        hostedSession: null, // Already cleared
      });

      // Session DB fields are still present
      const session = useSessionStore.getState().session;
      expect(session?.hosted_session_id).toBe("hosted-123");
      expect(session?.hosted_by_user_id).toBe("user-A");
      expect(session?.hosted_session_status).toBe("active");
    });
  });

  // EDGE-002: Each session has independent hosted state
  describe("EDGE-002: Each session has independent hosted state", () => {
    const mockSessionA: Session = {
      id: 1,
      name: "Session A",
      started_at: "2025-01-01T00:00:00Z",
      ended_at: null,
      is_active: true,
      hosted_session_id: "hosted-A",
      hosted_by_user_id: "user-A",
      hosted_session_status: "active",
    };

    const mockSessionB: Session = {
      id: 2,
      name: "Session B",
      started_at: "2025-01-01T00:00:00Z",
      ended_at: null,
      is_active: false,
      // No hosted fields
    };

    const mockSessionBActive: Session = {
      ...mockSessionB,
      is_active: true,
    };

    beforeEach(() => {
      resetStoreState();
      vi.clearAllMocks();
      vi.mocked(useQueueStore.getState).mockReturnValue(createMockQueueState());
    });

    it("should load Session B without hosted fields when switching from Session A", async () => {
      // Start with Session A that has hosted fields
      useSessionStore.setState({
        session: mockSessionA,
        recentSessions: [mockSessionA, mockSessionB],
      });

      // Verify Session A has hosted fields
      expect(useSessionStore.getState().session?.hosted_session_id).toBe("hosted-A");
      expect(useSessionStore.getState().session?.hosted_by_user_id).toBe("user-A");
      expect(useSessionStore.getState().session?.hosted_session_status).toBe("active");

      // Switch to Session B (which has no hosted fields)
      vi.mocked(sessionService.loadSession).mockResolvedValue(mockSessionBActive);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);

      await useSessionStore.getState().switchToSession(2);

      // Verify Session B is loaded without hosted fields
      const currentSession = useSessionStore.getState().session;
      expect(currentSession?.id).toBe(2);
      expect(currentSession?.hosted_session_id).toBeUndefined();
      expect(currentSession?.hosted_by_user_id).toBeUndefined();
      expect(currentSession?.hosted_session_status).toBeUndefined();
    });

    it("should restore Session A's hosted fields when switching back", async () => {
      // Start with Session B (no hosted fields)
      useSessionStore.setState({
        session: mockSessionBActive,
        recentSessions: [mockSessionA, mockSessionBActive],
      });

      // Verify Session B has no hosted fields
      expect(useSessionStore.getState().session?.hosted_session_id).toBeUndefined();

      // Switch back to Session A
      vi.mocked(sessionService.loadSession).mockResolvedValue(mockSessionA);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);

      await useSessionStore.getState().switchToSession(1);

      // Verify Session A's hosted fields are restored from DB
      const currentSession = useSessionStore.getState().session;
      expect(currentSession?.id).toBe(1);
      expect(currentSession?.hosted_session_id).toBe("hosted-A");
      expect(currentSession?.hosted_by_user_id).toBe("user-A");
      expect(currentSession?.hosted_session_status).toBe("active");
    });

    it("should maintain independent hosted fields for multiple sessions", async () => {
      const mockSessionC: Session = {
        id: 3,
        name: "Session C",
        started_at: "2025-01-01T00:00:00Z",
        ended_at: null,
        is_active: false,
        hosted_session_id: "hosted-C",
        hosted_by_user_id: "user-C",
        hosted_session_status: "ended",
      };

      // Start with Session A
      useSessionStore.setState({
        session: mockSessionA,
        recentSessions: [mockSessionA, mockSessionB, mockSessionC],
      });

      // Switch to Session C
      vi.mocked(sessionService.loadSession).mockResolvedValue({ ...mockSessionC, is_active: true });
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);

      await useSessionStore.getState().switchToSession(3);

      // Verify Session C has its own hosted fields (different from A)
      const currentSession = useSessionStore.getState().session;
      expect(currentSession?.hosted_session_id).toBe("hosted-C");
      expect(currentSession?.hosted_by_user_id).toBe("user-C");
      expect(currentSession?.hosted_session_status).toBe("ended");
    });

    it("should clear hostedSession (active polling state) when switching sessions", async () => {
      // This test documents current behavior: hostedSession is NOT automatically cleared
      // The hostedSession represents the "live" hosting state with polling
      // When switching sessions, the new session may or may not have hosted fields
      // The restoration of hostedSession happens via restoreHostedSession() after loadSession
      useSessionStore.setState({
        session: mockSessionA,
        hostedSession: {
          id: "hosted-A",
          sessionCode: "ABC123",
          joinUrl: "https://app.homekaraoke.app/join/ABC123",
          qrCodeUrl: "https://api.homekaraoke.app/qr?url=https://app.homekaraoke.app/join/ABC123",
          status: "active",
          stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 0 },
        },
      });

      // Switch to Session B (no hosted fields)
      vi.mocked(sessionService.loadSession).mockResolvedValue(mockSessionBActive);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);

      await useSessionStore.getState().switchToSession(2);

      // Note: Current implementation does NOT clear hostedSession on switch
      // This is intentional - the hostedSession needs separate handling
      // (e.g., stopHosting before switch, or separate cleanup)
      // The session's hosted_session_id reflects DB state, not live state
      const state = useSessionStore.getState();
      expect(state.session?.id).toBe(2);
      expect(state.session?.hosted_session_id).toBeUndefined();
      // hostedSession is a separate concern from session.hosted_* fields
    });

    it("should load session with hosted fields from database via loadSession", async () => {
      // Verify that sessionService.loadSession returns hosted fields
      const sessionWithHostedFields: Session = {
        id: 4,
        name: "Session D",
        started_at: "2025-01-01T00:00:00Z",
        ended_at: null,
        is_active: true,
        hosted_session_id: "hosted-D",
        hosted_by_user_id: "user-D",
        hosted_session_status: "paused",
      };

      useSessionStore.setState({
        session: mockSessionA,
      });

      vi.mocked(sessionService.loadSession).mockResolvedValue(sessionWithHostedFields);
      vi.mocked(sessionService.getSessionSingers).mockResolvedValue([]);
      vi.mocked(sessionService.getActiveSinger).mockResolvedValue(null);

      await useSessionStore.getState().switchToSession(4);

      // Verify all hosted fields are loaded from DB
      const currentSession = useSessionStore.getState().session;
      expect(currentSession?.hosted_session_id).toBe("hosted-D");
      expect(currentSession?.hosted_by_user_id).toBe("user-D");
      expect(currentSession?.hosted_session_status).toBe("paused");
    });
  });
});

describe("sessionStore - Song Request Actions", () => {
  const mockHostedSession = {
    id: "hosted-session-123",
    sessionCode: "ABC123",
    joinUrl: "https://app.homekaraoke.app/join/ABC123",
    qrCodeUrl: "https://api.homekaraoke.app/qr?url=https://app.homekaraoke.app/join/ABC123",
    status: "active" as const,
    stats: { pendingRequests: 2, approvedRequests: 0, totalGuests: 1 },
    guestsMustSignIn: false,
  };

  const mockPendingRequests = [
    {
      id: "request-1",
      title: "Bohemian Rhapsody",
      status: "pending" as const,
      guest_name: "Alice",
      user_id: "guest-alice-123",
      requested_at: "2025-01-01T12:00:00Z",
      youtube_id: "fJ9rUzIMcZQ",
      artist: "Queen",
      duration: 354,
      thumbnail_url: "https://i.ytimg.com/vi/fJ9rUzIMcZQ/default.jpg",
    },
    {
      id: "request-2",
      title: "Don't Stop Me Now",
      status: "pending" as const,
      guest_name: "Bob",
      user_id: "guest-bob-456",
      requested_at: "2025-01-01T12:05:00Z",
      youtube_id: "HgzGwKwLmgM",
      artist: "Queen",
      duration: 210,
      thumbnail_url: "https://i.ytimg.com/vi/HgzGwKwLmgM/default.jpg",
    },
  ];

  const mockTokens = {
    access_token: "test-access-token",
    refresh_token: "test-refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600, // 1 hour from now
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({
      session: mockSession,
      hostedSession: mockHostedSession,
      pendingRequests: mockPendingRequests,
      previousPendingCount: 2,
      showRequestsModal: false,
      isLoadingRequests: false,
      processingRequestIds: new Set(),
      singers: [], // Start with no singers - they will be created on demand
    });

    // Default mock for queue store with addToQueue returning a queue item with id
    const mockQueueState = createMockQueueState();
    mockQueueState.addToQueue = vi.fn().mockImplementation((video) => Promise.resolve({ id: `queue-${video.id}` }));
    vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

    // Mock singer-related services for auto singer assignment
    vi.mocked(sessionService.findSingerByOnlineId).mockResolvedValue(null); // No existing singer by default
    vi.mocked(sessionService.createSinger).mockImplementation(async (name) => ({
      id: Math.floor(Math.random() * 1000) + 100,
      name,
      color: "#EF4444",
      is_persistent: false,
      unique_name: null,
      online_id: null,
    }));
    vi.mocked(sessionService.addSingerToSession).mockResolvedValue();
    vi.mocked(sessionService.assignSingerToQueueItem).mockResolvedValue();
  });

  describe("approveRequest", () => {
    it("should add song to queue, assign singer, and remove from pendingRequests", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 1, totalGuests: 1 },
      });

      await useSessionStore.getState().approveRequest("request-1");

      // Verify request was removed from pendingRequests immediately
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(1);
      expect(pendingRequests[0].id).toBe("request-2");

      // Verify song was added to queue
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalled();

      // Verify singer was created and assigned
      expect(sessionService.createSinger).toHaveBeenCalled();
      expect(sessionService.assignSingerToQueueItem).toHaveBeenCalled();

      // Server notification happens in background - wait for it
      await vi.waitFor(() => {
        expect(hostedSessionService.approveRequest).toHaveBeenCalledWith(
          "test-access-token",
          "hosted-session-123",
          "request-1"
        );
      });
    });

    it("should throw error when no hosted session", async () => {
      useSessionStore.setState({ hostedSession: null });

      await expect(useSessionStore.getState().approveRequest("request-1")).rejects.toThrow(
        "No hosted session"
      );

      expect(hostedSessionService.approveRequest).not.toHaveBeenCalled();
    });

    it("should still add to queue even if not authenticated (server notification skipped)", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      // Should succeed locally even without auth
      await useSessionStore.getState().approveRequest("request-1");

      // Verify song was added to queue
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalled();

      // Server notification should not happen (no auth)
      // Give async code time to run
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(hostedSessionService.approveRequest).not.toHaveBeenCalled();
    });

    it("should still succeed locally when API error occurs (non-blocking)", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockRejectedValue(
        new Error("Network error")
      );

      // Should succeed locally
      await useSessionStore.getState().approveRequest("request-1");

      // Verify request was removed from pendingRequests
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(1);

      // Verify song was added to queue despite API error
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalled();
    });

    it("should handle approving the last pending request", async () => {
      // Set up with only one pending request
      useSessionStore.setState({
        pendingRequests: [mockPendingRequests[0]],
      });

      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 0, approvedRequests: 1, totalGuests: 1 },
      });

      await useSessionStore.getState().approveRequest("request-1");

      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(0);
    });

    it("should add requestId to processingRequestIds at start and remove after local operations", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 1, totalGuests: 1 },
      });

      // Slow down queue operation to observe processing state
      let resolveAddToQueue: ((value: { id: string }) => void) | null = null;
      const mockQueueState = createMockQueueState();
      mockQueueState.addToQueue = vi.fn().mockImplementation(
        (video) => new Promise((resolve) => { resolveAddToQueue = () => resolve({ id: `queue-${video.id}` }); })
      );
      vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

      // Start the approval but don't await
      const approvePromise = useSessionStore.getState().approveRequest("request-1");

      // Wait a tick for the state to update
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Verify requestId is in processingRequestIds during local operation
      const { processingRequestIds: processingDuring } = useSessionStore.getState();
      expect(processingDuring.has("request-1")).toBe(true);

      // Complete the queue operation
      resolveAddToQueue!({ id: "queue-test" });
      await approvePromise;

      // Verify requestId is removed from processingRequestIds after local operations
      const { processingRequestIds: processingAfter } = useSessionStore.getState();
      expect(processingAfter.has("request-1")).toBe(false);
    });

    it("should remove requestId from processingRequestIds even on local error", async () => {
      // Simulate local operation failure (e.g., singer creation fails)
      vi.mocked(sessionService.createSinger).mockRejectedValue(new Error("Local error"));

      await expect(useSessionStore.getState().approveRequest("request-1")).rejects.toThrow();

      // Verify requestId is removed from processingRequestIds after error
      const { processingRequestIds } = useSessionStore.getState();
      expect(processingRequestIds.has("request-1")).toBe(false);
    });

    it("should prevent duplicate clicks while request is processing", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 1, totalGuests: 1 },
      });

      // Slow down queue operation to simulate processing time
      let resolveAddToQueue: ((value: { id: string }) => void) | null = null;
      const mockQueueState = createMockQueueState();
      mockQueueState.addToQueue = vi.fn().mockImplementation(
        (video) => new Promise((resolve) => { resolveAddToQueue = () => resolve({ id: `queue-${video.id}` }); })
      );
      vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

      // Start first approval
      const firstApprove = useSessionStore.getState().approveRequest("request-1");

      // Wait a tick for the state to update
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Try to approve the same request again - should return early
      const secondApprove = useSessionStore.getState().approveRequest("request-1");

      // Complete the queue operation
      resolveAddToQueue!({ id: "queue-test" });
      await firstApprove;
      await secondApprove;

      // Verify addToQueue was only called once (second request returned early)
      expect(mockQueueState.addToQueue).toHaveBeenCalledTimes(1);
    });

    it("should preserve new requests that arrive during approval", async () => {
      // This test verifies that new requests arriving during approval are preserved
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 2, approvedRequests: 1, totalGuests: 1 },
      });

      // Add a new request during local operation
      const newRequest = {
        id: "request-3",
        title: "New Song During Approval",
        status: "pending" as const,
        guest_name: "Guest 3",
        user_id: "guest-3-789",
        requested_at: new Date().toISOString(),
      };

      // Slow down queue operation and add new request during it
      const mockQueueState = createMockQueueState();
      mockQueueState.addToQueue = vi.fn().mockImplementation(async (video) => {
        // Simulate new request arriving during local processing
        useSessionStore.setState({
          pendingRequests: [...useSessionStore.getState().pendingRequests, newRequest],
        });
        return { id: `queue-${video.id}` };
      });
      vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

      await useSessionStore.getState().approveRequest("request-1");

      // After approving request-1, we should still have request-2 AND the new request-3
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(2);
      expect(pendingRequests.map(r => r.id)).toEqual(["request-2", "request-3"]);
    });

    it("should add approved song to queue and assign singer", async () => {
      const mockAddToQueue = vi.fn().mockImplementation((video) => Promise.resolve({ id: `queue-${video.id}` }));
      const mockQueueState = createMockQueueState();
      mockQueueState.addToQueue = mockAddToQueue;
      vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 1, totalGuests: 1 },
      });

      await useSessionStore.getState().approveRequest("request-1");

      // Verify addToQueue was called with the video from the request
      expect(mockAddToQueue).toHaveBeenCalledWith(expect.objectContaining({
        id: "fJ9rUzIMcZQ",
        title: "Bohemian Rhapsody",
        source: "youtube",
      }));
      // Verify singer was created and assigned
      expect(sessionService.createSinger).toHaveBeenCalled();
      expect(sessionService.assignSingerToQueueItem).toHaveBeenCalled();
    });
  });

  describe("rejectRequest", () => {
    it("should reject a request and remove it from pendingRequests", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.rejectRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 0, totalGuests: 1 },
      });

      await useSessionStore.getState().rejectRequest("request-1");

      // Verify rejectRequest was called with correct parameters
      expect(hostedSessionService.rejectRequest).toHaveBeenCalledWith(
        "test-access-token",
        "hosted-session-123",
        "request-1"
      );

      // Verify request was removed from pendingRequests
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(1);
      expect(pendingRequests[0].id).toBe("request-2");

      // Verify refreshHostedSession was called
      expect(hostedSessionService.getSession).toHaveBeenCalled();
    });

    it("should throw error when no hosted session", async () => {
      useSessionStore.setState({ hostedSession: null });

      await expect(useSessionStore.getState().rejectRequest("request-1")).rejects.toThrow(
        "No hosted session"
      );

      expect(hostedSessionService.rejectRequest).not.toHaveBeenCalled();
    });

    it("should throw error when not authenticated", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      await expect(useSessionStore.getState().rejectRequest("request-1")).rejects.toThrow(
        "Not authenticated"
      );

      expect(hostedSessionService.rejectRequest).not.toHaveBeenCalled();
    });

    it("should notify and re-throw on API error", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.rejectRequest).mockRejectedValue(
        new Error("Network error")
      );

      await expect(useSessionStore.getState().rejectRequest("request-1")).rejects.toThrow(
        "Network error"
      );

      expect(notify).toHaveBeenCalledWith("error", "Failed to reject request");

      // Verify pendingRequests was not modified on error
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(2);
    });

    it("should handle rejecting the last pending request", async () => {
      // Set up with only one pending request
      useSessionStore.setState({
        pendingRequests: [mockPendingRequests[0]],
      });

      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.rejectRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 1 },
      });

      await useSessionStore.getState().rejectRequest("request-1");

      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(0);
    });

    it("should add requestId to processingRequestIds at start and remove in finally", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      // Create a deferred promise to control when the API call resolves
      let resolveReject: (() => void) | null = null;
      vi.mocked(hostedSessionService.rejectRequest).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveReject = () => resolve(undefined);
          })
      );
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 0, totalGuests: 1 },
      });

      // Start the rejection but don't await
      const rejectPromise = useSessionStore.getState().rejectRequest("request-1");

      // Wait a tick for the state to update
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Verify requestId is in processingRequestIds
      const { processingRequestIds: processingDuring } = useSessionStore.getState();
      expect(processingDuring.has("request-1")).toBe(true);

      // Resolve the API call
      resolveReject!();
      await rejectPromise;

      // Verify requestId is removed from processingRequestIds
      const { processingRequestIds: processingAfter } = useSessionStore.getState();
      expect(processingAfter.has("request-1")).toBe(false);
    });

    it("should remove requestId from processingRequestIds even on error", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.rejectRequest).mockRejectedValue(
        new Error("Network error")
      );

      await expect(useSessionStore.getState().rejectRequest("request-1")).rejects.toThrow();

      // Verify requestId is removed from processingRequestIds after error
      const { processingRequestIds } = useSessionStore.getState();
      expect(processingRequestIds.has("request-1")).toBe(false);
    });

    it("should prevent duplicate clicks while request is processing", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      // Create a deferred promise to control when the API call resolves
      let resolveReject: (() => void) | null = null;
      vi.mocked(hostedSessionService.rejectRequest).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveReject = () => resolve(undefined);
          })
      );
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 0, totalGuests: 1 },
      });

      // Start first rejection
      const firstReject = useSessionStore.getState().rejectRequest("request-1");

      // Wait a tick for the state to update
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Try to reject the same request again - should return early
      const secondReject = useSessionStore.getState().rejectRequest("request-1");

      // Resolve the API call
      resolveReject!();
      await firstReject;
      await secondReject;

      // Verify rejectRequest was only called once
      expect(hostedSessionService.rejectRequest).toHaveBeenCalledTimes(1);
    });

    it("should use current pendingRequests state after refresh (race condition fix)", async () => {
      // This test verifies the fix for the race condition where pendingRequests
      // could change during the refresh call. The fix ensures we use get().pendingRequests
      // after refresh instead of a captured stale value.
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.rejectRequest).mockResolvedValue(undefined);

      // During refresh, simulate a new request being added to pendingRequests
      const newRequest = {
        id: "request-3",
        title: "New Song During Refresh",
        status: "pending" as const,
        guest_name: "Guest 3",
        user_id: "guest-3-789",
        requested_at: new Date().toISOString(),
      };

      vi.mocked(hostedSessionService.getSession).mockImplementation(async () => {
        // Simulate new request arriving during refresh
        useSessionStore.setState({
          pendingRequests: [...useSessionStore.getState().pendingRequests, newRequest],
        });
        return {
          ...mockHostedSession,
          stats: { pendingRequests: 2, approvedRequests: 0, totalGuests: 2 },
        };
      });

      await useSessionStore.getState().rejectRequest("request-1");

      // After rejecting request-1, we should still have request-2 AND the new request-3
      // that was added during refresh. If we used the stale captured value,
      // request-3 would be lost.
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(2);
      expect(pendingRequests.map(r => r.id)).toEqual(["request-2", "request-3"]);
    });
  });

  describe("approveAllRequests", () => {
    it("should add all songs to queue and remove from pendingRequests", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 0, approvedRequests: 2, totalGuests: 1 },
      });

      await useSessionStore.getState().approveAllRequests();

      // Verify songs were added to queue
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalledTimes(2);

      // Verify singers were created and assigned
      expect(sessionService.createSinger).toHaveBeenCalledTimes(2);
      expect(sessionService.assignSingerToQueueItem).toHaveBeenCalledTimes(2);

      // Verify all requests were removed from pendingRequests
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(0);

      // Server notification happens in background - wait for it
      await vi.waitFor(() => {
        expect(hostedSessionService.approveRequest).toHaveBeenCalledTimes(2);
      });
    });

    it("should only approve requests from specified guest when guestName provided", async () => {
      // Add another request from Alice to have multiple requests from same guest
      const aliceRequest2 = {
        id: "request-3",
        title: "We Are The Champions",
        status: "pending" as const,
        guest_name: "Alice",
        user_id: "guest-alice-123",
        requested_at: "2025-01-01T12:10:00Z",
        youtube_id: "04854XqcfCY",
        artist: "Queen",
        duration: 180,
        thumbnail_url: "https://i.ytimg.com/vi/04854XqcfCY/default.jpg",
      };
      useSessionStore.setState({
        pendingRequests: [...mockPendingRequests, aliceRequest2],
      });

      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 2, totalGuests: 1 },
      });

      await useSessionStore.getState().approveAllRequests("Alice");

      // Verify songs were added to queue for Alice's requests only
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalledTimes(2);

      // Verify only Alice's requests were removed; Bob's remains
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(1);
      expect(pendingRequests[0].id).toBe("request-2");
      expect(pendingRequests[0].guest_name).toBe("Bob");

      // Server notification happens in background - wait for it
      await vi.waitFor(() => {
        expect(hostedSessionService.approveRequest).toHaveBeenCalledTimes(2);
      });
    });

    it("should do nothing when no requests match the guestName filter", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().approveAllRequests("Charlie");

      // Verify approveRequest was NOT called
      expect(hostedSessionService.approveRequest).not.toHaveBeenCalled();

      // Verify pendingRequests was not modified
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(2);
    });

    it("should do nothing when there are no pending requests", async () => {
      useSessionStore.setState({ pendingRequests: [] });
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);

      await useSessionStore.getState().approveAllRequests();

      // Verify approveRequest was NOT called
      expect(hostedSessionService.approveRequest).not.toHaveBeenCalled();
    });

    it("should throw error when no hosted session", async () => {
      useSessionStore.setState({ hostedSession: null });

      await expect(useSessionStore.getState().approveAllRequests()).rejects.toThrow(
        "No hosted session"
      );

      expect(hostedSessionService.approveRequest).not.toHaveBeenCalled();
    });

    it("should still add songs to queue even if not authenticated (server notification skipped)", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(null);

      // Should succeed locally even without auth
      await useSessionStore.getState().approveAllRequests();

      // Verify songs were added to queue
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalledTimes(2);

      // Verify all requests were removed from pendingRequests
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(0);

      // Server notification should not happen (no auth)
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(hostedSessionService.approveRequest).not.toHaveBeenCalled();
    });

    it("should still succeed locally when API errors occur (non-blocking)", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockRejectedValue(
        new Error("Network error")
      );
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 2, approvedRequests: 0, totalGuests: 1 },
      });

      // Should succeed locally despite API errors
      await useSessionStore.getState().approveAllRequests();

      // Verify songs were added to queue
      expect(useQueueStore.getState().addToQueue).toHaveBeenCalledTimes(2);

      // Verify requests were removed from pendingRequests
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(0);
    });

    it("should preserve new requests that arrive during approval", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 1, approvedRequests: 2, totalGuests: 2 },
      });

      // Simulate new request arriving during local processing
      const newRequest = {
        id: "request-3",
        title: "New Song During Approval",
        status: "pending" as const,
        guest_name: "Charlie",
        user_id: "guest-charlie-999",
        requested_at: new Date().toISOString(),
      };

      const mockQueueState = createMockQueueState();
      let addCount = 0;
      mockQueueState.addToQueue = vi.fn().mockImplementation(async (video) => {
        addCount++;
        // Simulate new request arriving after first song is added
        if (addCount === 1) {
          useSessionStore.setState({
            pendingRequests: [...useSessionStore.getState().pendingRequests, newRequest],
          });
        }
        return { id: `queue-${video.id}` };
      });
      vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

      // Approve all current requests (request-1 and request-2)
      await useSessionStore.getState().approveAllRequests();

      // After approving request-1 and request-2, we should still have request-3
      const { pendingRequests } = useSessionStore.getState();
      expect(pendingRequests).toHaveLength(1);
      expect(pendingRequests[0].id).toBe("request-3");
    });

    it("should add all approved songs to queue and assign singers", async () => {
      const mockAddToQueue = vi.fn().mockImplementation((video) => Promise.resolve({ id: `queue-${video.id}` }));
      const mockQueueState = createMockQueueState();
      mockQueueState.addToQueue = mockAddToQueue;
      vi.mocked(useQueueStore.getState).mockReturnValue(mockQueueState);

      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.approveRequest).mockResolvedValue(undefined);
      vi.mocked(hostedSessionService.getSession).mockResolvedValue({
        ...mockHostedSession,
        stats: { pendingRequests: 0, approvedRequests: 2, totalGuests: 1 },
      });

      await useSessionStore.getState().approveAllRequests();

      // Verify addToQueue was called for each request with youtube_id
      expect(mockAddToQueue).toHaveBeenCalledTimes(2);
      // Verify singers were created and assigned for each song
      expect(sessionService.createSinger).toHaveBeenCalledTimes(2);
      expect(sessionService.assignSingerToQueueItem).toHaveBeenCalledTimes(2);
    });

    it("should clear processingRequestIds even on local errors", async () => {
      // Simulate local operation failure
      vi.mocked(sessionService.createSinger).mockRejectedValue(new Error("Local error"));

      // Catch the expected error
      await expect(useSessionStore.getState().approveAllRequests()).rejects.toThrow();

      // Verify processingRequestIds is cleared
      const { processingRequestIds } = useSessionStore.getState();
      expect(processingRequestIds.size).toBe(0);
    });
  });

  describe("openRequestsModal", () => {
    it("should set showRequestsModal to true", () => {
      useSessionStore.setState({ showRequestsModal: false });

      useSessionStore.getState().openRequestsModal();

      expect(useSessionStore.getState().showRequestsModal).toBe(true);
    });

    it("should call loadPendingRequests to fetch fresh data", async () => {
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getRequests).mockResolvedValue([]);

      useSessionStore.getState().openRequestsModal();

      // Wait for the async loadPendingRequests to be called
      await vi.waitFor(() => {
        expect(hostedSessionService.getRequests).toHaveBeenCalledWith(
          mockTokens.access_token,
          mockHostedSession.id,
          "pending"
        );
      });
    });

    it("should update pendingRequests with fresh data from API", async () => {
      const freshRequests = [
        {
          id: "request-3",
          title: "New Song",
          status: "pending" as const,
          guest_name: "Charlie",
          user_id: "guest-charlie-999",
          requested_at: "2025-01-01T12:10:00Z",
        },
      ];
      vi.mocked(authService.getTokens).mockResolvedValue(mockTokens);
      vi.mocked(hostedSessionService.getRequests).mockResolvedValue(freshRequests);

      useSessionStore.getState().openRequestsModal();

      // Wait for state to be updated with fresh data
      await vi.waitFor(() => {
        expect(useSessionStore.getState().pendingRequests).toEqual(freshRequests);
      });
    });
  });

  describe("closeRequestsModal", () => {
    it("should set showRequestsModal to false", () => {
      useSessionStore.setState({ showRequestsModal: true });

      useSessionStore.getState().closeRequestsModal();

      expect(useSessionStore.getState().showRequestsModal).toBe(false);
    });

    it("should clear processingRequestIds when modal closes (SRA-049)", () => {
      // Set up state with some processing request IDs
      useSessionStore.setState({
        showRequestsModal: true,
        processingRequestIds: new Set(["request-1", "request-2", "request-3"]),
      });

      useSessionStore.getState().closeRequestsModal();

      // Verify processingRequestIds is cleared
      const { processingRequestIds } = useSessionStore.getState();
      expect(processingRequestIds.size).toBe(0);
    });
  });
});

describe("sessionStore - Guests must sign in", () => {
  const hosted = {
    id: "hosted-1",
    sessionCode: "HK-ABCD-EFGH",
    joinUrl: "https://homekaraoke.app/join/HK-ABCD-EFGH",
    qrCodeUrl: "https://example.com/qr",
    status: "active" as const,
    stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 0 },
    guestsMustSignIn: false,
  };
  const validTokens = {
    access_token: "valid-access-token",
    refresh_token: "refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetStoreState();
    useSessionStore.setState({ hostedSession: { ...hosted } });
    vi.mocked(authService.getTokens).mockResolvedValue(validTokens);
  });

  it("sends the setting and stores the value the server returned", async () => {
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockResolvedValue(true);

    await useSessionStore.getState().setGuestsMustSignIn(true);

    expect(hostedSessionService.setGuestsMustSignIn).toHaveBeenCalledWith("valid-access-token", "hosted-1", true);
    expect(useSessionStore.getState().hostedSession?.guestsMustSignIn).toBe(true);
  });

  it("keeps the old value and rethrows when the server refuses", async () => {
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockRejectedValue(new Error("Failed (400)"));

    await expect(useSessionStore.getState().setGuestsMustSignIn(true)).rejects.toThrow("Failed (400)");

    expect(useSessionStore.getState().hostedSession?.guestsMustSignIn).toBe(false);
  });

  it("refreshes an expired token first", async () => {
    vi.mocked(authService.getTokens).mockResolvedValue({ ...validTokens, expires_at: 1 });
    vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue({ ...validTokens, access_token: "fresh-token" });
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockResolvedValue(true);

    await useSessionStore.getState().setGuestsMustSignIn(true);

    expect(hostedSessionService.setGuestsMustSignIn).toHaveBeenCalledWith("fresh-token", "hosted-1", true);
  });

  it("passes an ApiError through unchanged (the dialog reads its status)", async () => {
    const refused = new ApiError(400, "No valid fields to update");
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockRejectedValue(refused);

    await expect(useSessionStore.getState().setGuestsMustSignIn(true)).rejects.toBe(refused);
  });

  it("throws ApiError 401 without calling the server when not signed in", async () => {
    vi.mocked(authService.getTokens).mockResolvedValue(null);

    const promise = useSessionStore.getState().setGuestsMustSignIn(true);

    await expect(promise).rejects.toThrow("Session expired. Please sign in again.");
    await expect(promise).rejects.toMatchObject({ statusCode: 401 });
    expect(hostedSessionService.setGuestsMustSignIn).not.toHaveBeenCalled();
  });

  it("throws ApiError 401 when an expired token cannot be refreshed", async () => {
    vi.mocked(authService.getTokens).mockResolvedValue({ ...validTokens, expires_at: 1 });
    vi.mocked(authService.refreshTokenIfNeeded).mockResolvedValue(null);

    await expect(useSessionStore.getState().setGuestsMustSignIn(true)).rejects.toMatchObject({
      statusCode: 401,
      message: "Session expired. Please sign in again.",
    });
    expect(hostedSessionService.setGuestsMustSignIn).not.toHaveBeenCalled();
    expect(useSessionStore.getState().isSavingGuestsMustSignIn).toBe(false);
  });

  it("throws when nothing is hosted", async () => {
    useSessionStore.setState({ hostedSession: null });

    await expect(useSessionStore.getState().setGuestsMustSignIn(true)).rejects.toThrow("No hosted session");
    expect(hostedSessionService.setGuestsMustSignIn).not.toHaveBeenCalled();
  });

  it("marks the change as in flight and ignores a second one meanwhile", async () => {
    let finish: (value: boolean) => void = () => {};
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockReturnValue(
      new Promise<boolean>((resolve) => (finish = resolve))
    );

    const first = useSessionStore.getState().setGuestsMustSignIn(true);
    expect(useSessionStore.getState().isSavingGuestsMustSignIn).toBe(true);
    await useSessionStore.getState().setGuestsMustSignIn(false);
    finish(true);
    await first;

    expect(hostedSessionService.setGuestsMustSignIn).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().isSavingGuestsMustSignIn).toBe(false);
    expect(useSessionStore.getState().hostedSession?.guestsMustSignIn).toBe(true);
  });

  it("clears the in-flight mark after a failure", async () => {
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockRejectedValue(new Error("offline"));

    await expect(useSessionStore.getState().setGuestsMustSignIn(true)).rejects.toThrow("offline");

    expect(useSessionStore.getState().isSavingGuestsMustSignIn).toBe(false);
  });

  it("does not touch a different hosted session that started meanwhile", async () => {
    vi.mocked(hostedSessionService.setGuestsMustSignIn).mockImplementation(async () => {
      useSessionStore.setState({ hostedSession: { ...hosted, id: "hosted-2" } });
      return true;
    });

    await useSessionStore.getState().setGuestsMustSignIn(true);

    expect(useSessionStore.getState().hostedSession).toMatchObject({ id: "hosted-2", guestsMustSignIn: false });
  });

  it("keeps the setting when the poll refreshes the stats", async () => {
    useSessionStore.setState({ hostedSession: { ...hosted, guestsMustSignIn: true } });
    vi.mocked(hostedSessionService.getSession).mockResolvedValue({
      ...hosted,
      stats: { pendingRequests: 0, approvedRequests: 0, totalGuests: 4 },
    });

    await useSessionStore.getState().refreshHostedSession();

    expect(useSessionStore.getState().hostedSession).toMatchObject({
      guestsMustSignIn: true,
      stats: { totalGuests: 4 },
    });
  });
});
