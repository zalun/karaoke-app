import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HostSessionModal } from "./HostSessionModal";
import { ApiError } from "../../services/hostedSession";

interface MockHostedSession {
  id: string;
  sessionCode: string;
  joinUrl: string;
  qrCodeUrl: string;
  stats: { totalGuests: number; pendingRequests: number };
  guestsMustSignIn: boolean;
}

interface MockSessionState {
  hostedSession: MockHostedSession | null;
  showHostModal: boolean;
  closeHostModal: ReturnType<typeof vi.fn>;
  stopHosting: ReturnType<typeof vi.fn>;
  setGuestsMustSignIn: ReturnType<typeof vi.fn>;
  isSavingGuestsMustSignIn: boolean;
}

interface MockSettingsState {
  settings: Record<string, string>;
}

let mockSessionStore: MockSessionState;
let mockSettingsStore: MockSettingsState;

vi.mock("../../stores", () => ({
  useSessionStore: () => mockSessionStore,
}));

vi.mock("../../stores/settingsStore", () => ({
  SETTINGS_KEYS: {
    AUTO_ACCEPT_GUEST_REQUESTS: "auto_accept_guest_requests",
  },
  useSettingsStore: (selector?: (state: MockSettingsState) => unknown) => {
    if (selector) {
      return selector(mockSettingsStore);
    }
    return mockSettingsStore;
  },
}));

const mockNotify = vi.fn();
vi.mock("../../stores/notificationStore", () => ({
  notify: (...args: unknown[]) => mockNotify(...args),
}));

vi.mock("./JoinCodeQR", () => ({
  JoinCodeQR: () => <div data-testid="qr-mock" />,
}));

vi.mock("lucide-react", () => ({
  X: () => <span />,
  Copy: () => <span />,
  Check: () => <span />,
  StopCircle: () => <span />,
  Users: () => <span />,
  Clock: () => <span />,
  ShieldCheck: () => <span data-testid="shield-icon" />,
}));

function setup(autoAccept: boolean, guestsMustSignIn = false) {
  mockSessionStore = {
    hostedSession: {
      id: "session-1",
      sessionCode: "HK-TEST-0001",
      joinUrl: "https://homekaraoke.app/join/HK-TEST-0001",
      qrCodeUrl: "https://example.com/qr",
      stats: { totalGuests: 1, pendingRequests: 0 },
      guestsMustSignIn,
    },
    showHostModal: true,
    closeHostModal: vi.fn(),
    stopHosting: vi.fn(),
    setGuestsMustSignIn: vi.fn().mockResolvedValue(undefined),
    isSavingGuestsMustSignIn: false,
  };
  mockSettingsStore = {
    settings: {
      auto_accept_guest_requests: autoAccept ? "true" : "false",
    },
  };
}

describe("HostSessionModal — manual-approval badge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the Manual approval: ON badge when auto-accept is off (host opted out)", () => {
    setup(false);
    render(<HostSessionModal />);
    const badge = screen.getByTestId("manual-approval-badge");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent("Manual approval: ON");
  });

  it("does not render the badge when auto-accept is on (default)", () => {
    setup(true);
    render(<HostSessionModal />);
    expect(screen.queryByTestId("manual-approval-badge")).not.toBeInTheDocument();
  });
});

describe("HostSessionModal — Guests must sign in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the switch off by default", () => {
    setup(true);
    render(<HostSessionModal />);
    const toggle = screen.getByRole("switch", { name: "Guests must sign in" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toBeEnabled();
  });

  it("shows the switch on when the session requires sign-in", () => {
    setup(true, true);
    render(<HostSessionModal />);
    expect(screen.getByRole("switch", { name: "Guests must sign in" })).toHaveAttribute("aria-checked", "true");
  });

  it.each([
    [false, true],
    [true, false],
  ])("from %s asks the store for %s", async (current, next) => {
    setup(true, current);
    render(<HostSessionModal />);

    fireEvent.click(screen.getByRole("switch", { name: "Guests must sign in" }));

    await waitFor(() => expect(mockSessionStore.setGuestsMustSignIn).toHaveBeenCalledWith(next));
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("is turned off while a change is being saved", () => {
    setup(true);
    mockSessionStore.isSavingGuestsMustSignIn = true;
    render(<HostSessionModal />);
    expect(screen.getByRole("switch", { name: "Guests must sign in" })).toBeDisabled();
  });

  it("says when the website does not support the setting yet", async () => {
    setup(true);
    mockSessionStore.setGuestsMustSignIn.mockRejectedValue(new ApiError(400, "No valid fields to update"));
    render(<HostSessionModal />);

    fireEvent.click(screen.getByRole("switch", { name: "Guests must sign in" }));

    await waitFor(() =>
      expect(mockNotify).toHaveBeenCalledWith("error", "The website does not support this setting yet.")
    );
  });

  it.each([
    ["a network error", new Error("Network error: offline")],
    ["a server error", new ApiError(500, "boom")],
  ])("tells the host to try again after %s", async (_label, error) => {
    setup(true);
    mockSessionStore.setGuestsMustSignIn.mockRejectedValue(error);
    render(<HostSessionModal />);

    fireEvent.click(screen.getByRole("switch", { name: "Guests must sign in" }));

    await waitFor(() =>
      expect(mockNotify).toHaveBeenCalledWith("error", "Could not change the sign-in setting. Try again.")
    );
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it("tells the host to sign in again when the sign-in expired", async () => {
    setup(true);
    mockSessionStore.setGuestsMustSignIn.mockRejectedValue(new ApiError(401, "Session expired. Please sign in again."));
    render(<HostSessionModal />);

    fireEvent.click(screen.getByRole("switch", { name: "Guests must sign in" }));

    await waitFor(() =>
      expect(mockNotify).toHaveBeenCalledWith(
        "error",
        "Your sign-in has expired. Sign in again to change this setting."
      )
    );
  });

  it("does not flip the switch before the store has the answer", async () => {
    setup(true);
    let fail: (error: Error) => void = () => {};
    mockSessionStore.setGuestsMustSignIn.mockReturnValue(new Promise<void>((_, reject) => (fail = reject)));
    render(<HostSessionModal />);
    const toggle = screen.getByRole("switch", { name: "Guests must sign in" });

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fail(new Error("Network error: offline"));
    await waitFor(() => expect(mockNotify).toHaveBeenCalled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });
});
