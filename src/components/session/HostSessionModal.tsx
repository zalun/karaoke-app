import { useState } from "react";
import { X, Copy, Check, StopCircle, Users, Clock, ShieldCheck } from "lucide-react";
import { useSessionStore } from "../../stores";
import { useSettingsStore, SETTINGS_KEYS } from "../../stores/settingsStore";
import { notify } from "../../stores/notificationStore";
import { JoinCodeQR } from "./JoinCodeQR";
import { ApiError } from "../../services/hostedSession";

export function HostSessionModal() {
  const {
    hostedSession,
    showHostModal,
    closeHostModal,
    stopHosting,
    setGuestsMustSignIn,
    isSavingGuestsMustSignIn,
  } = useSessionStore();
  // Auto-accept is on by default; only badge when the host has opted into manual approval.
  const manualApproval = useSettingsStore(
    (state) => state.settings[SETTINGS_KEYS.AUTO_ACCEPT_GUEST_REQUESTS] === "false",
  );
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isStoppingHost, setIsStoppingHost] = useState(false);

  if (!showHostModal || !hostedSession) {
    return null;
  }

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(hostedSession.sessionCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      notify("error", "Failed to copy code to clipboard");
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(hostedSession.joinUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      notify("error", "Failed to copy link to clipboard");
    }
  };

  const handleToggleGuestsMustSignIn = async () => {
    try {
      await setGuestsMustSignIn(!hostedSession.guestsMustSignIn);
    } catch (error) {
      // Logged in the store; the switch keeps the value it had.
      // The app sends only this one boolean field, so a 400 means the website predates the
      // setting ("No valid fields to update"): trying again will not help. A 401 means the
      // host's sign-in expired (the store reports that as 401 too).
      const status = error instanceof ApiError ? error.statusCode : undefined;
      notify(
        "error",
        status === 400
          ? "The website does not support this setting yet."
          : status === 401
            ? "Your sign-in has expired. Sign in again to change this setting."
            : "Could not change the sign-in setting. Try again."
      );
    }
  };

  const handleStopHosting = async () => {
    setIsStoppingHost(true);
    try {
      await stopHosting();
      closeHostModal();
    } catch {
      // Error is logged in the store
    } finally {
      setIsStoppingHost(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      data-tauri-drag-region
    >
      <div className="bg-gray-800 rounded-lg p-6 w-[400px] max-h-[calc(100vh-2rem)] overflow-y-auto shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-lg font-medium text-white">Session Hosted</h3>
          <button
            onClick={closeHostModal}
            className="text-gray-400 hover:text-white transition-colors"
            title="Close"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        {/* Join Code - Large Display */}
        <div className="text-center mb-6">
          <p className="text-sm text-gray-400 mb-2">Join Code</p>
          <p className="text-4xl font-bold font-mono text-white tracking-wider">
            {hostedSession.sessionCode}
          </p>
          {manualApproval && (
            <div
              className="inline-flex items-center gap-1 mt-3 px-2 py-0.5 bg-yellow-900/40 border border-yellow-700 rounded text-xs text-yellow-200"
              data-testid="manual-approval-badge"
            >
              <ShieldCheck size={12} />
              <span>Manual approval: ON</span>
            </div>
          )}
        </div>

        {/* QR Code */}
        <div className="flex justify-center mb-6">
          <JoinCodeQR url={hostedSession.qrCodeUrl} size={200} />
        </div>

        {/* Join URL */}
        <div className="text-center mb-6">
          <p className="text-sm text-gray-400 break-all">{hostedSession.joinUrl}</p>
        </div>

        {/* Copy Buttons */}
        <div className="flex gap-3 mb-6">
          <button
            onClick={handleCopyCode}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded transition-colors"
          >
            {copiedCode ? <Check size={16} className="text-green-400" /> : <Copy size={16} />}
            {copiedCode ? "Copied!" : "Copy Code"}
          </button>
          <button
            onClick={handleCopyLink}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded transition-colors"
          >
            {copiedLink ? <Check size={16} className="text-green-400" /> : <Copy size={16} />}
            {copiedLink ? "Copied!" : "Copy Link"}
          </button>
        </div>

        {/* Stats */}
        <div className="flex justify-center gap-6 mb-6 py-3 bg-gray-900/50 rounded">
          <div className="flex items-center gap-2 text-gray-300">
            <Users size={16} />
            <span className="text-sm">
              {hostedSession.stats.totalGuests} {hostedSession.stats.totalGuests === 1 ? "guest" : "guests"}
            </span>
          </div>
          <div className="flex items-center gap-2 text-gray-300">
            <Clock size={16} />
            <span className="text-sm">
              {hostedSession.stats.pendingRequests} pending
            </span>
          </div>
        </div>

        {/* Guests must sign in */}
        <div className="flex items-center justify-between gap-4 mb-6">
          <div>
            <p id="guests-must-sign-in-label" className="text-sm text-white">
              Guests must sign in
            </p>
            <p id="guests-must-sign-in-description" className="text-xs text-gray-400">
              Only guests with an account can join. Guests already in the session stay.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={hostedSession.guestsMustSignIn}
            aria-labelledby="guests-must-sign-in-label"
            aria-describedby="guests-must-sign-in-description"
            onClick={handleToggleGuestsMustSignIn}
            disabled={isSavingGuestsMustSignIn}
            data-testid="guests-must-sign-in-switch"
            className={`relative shrink-0 w-11 h-6 rounded-full transition-colors disabled:opacity-50 ${
              hostedSession.guestsMustSignIn ? "bg-blue-600" : "bg-gray-600"
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${
                hostedSession.guestsMustSignIn ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Stop Hosting Button */}
        <button
          onClick={handleStopHosting}
          disabled={isStoppingHost}
          className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-500 disabled:bg-gray-600 text-white rounded transition-colors"
        >
          <StopCircle size={16} />
          {isStoppingHost ? "Stopping..." : "Stop Hosting"}
        </button>
      </div>
    </div>
  );
}
