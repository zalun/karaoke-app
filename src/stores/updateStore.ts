import { updateService, createLogger } from "../services";
import type { DownloadProgress, UpdateInfo } from "../services/update";
import { notify, useNotificationStore, type NotificationAction } from "./notificationStore";

const log = createLogger("UpdateCheck");

// LocalStorage key for dismissed version
const DISMISSED_VERSION_KEY = "karaoke:dismissed-update-version";

/**
 * Check for app updates and show a notification if one is available.
 * Remembers dismissed versions to avoid showing the same notification again.
 */
export async function checkForUpdate(): Promise<void> {
  log.debug("Checking for updates...");

  try {
    const info = await updateService.checkForUpdate();

    if (!info.update_available) {
      log.debug("Already on latest version");
      return;
    }

    // Check if user already dismissed this version
    const dismissedVersion = localStorage.getItem(DISMISSED_VERSION_KEY);
    if (dismissedVersion === info.latest_version) {
      log.debug(`Update ${info.latest_version} was previously dismissed`);
      return;
    }

    log.info(
      `Update available: ${info.current_version} -> ${info.latest_version}`
    );

    // latest_version already includes "v" prefix from GitHub tag_name
    notify("info", `Update available: ${info.latest_version}`, updateAction(info));

    // Mark this version as notified so we don't show it again
    localStorage.setItem(DISMISSED_VERSION_KEY, info.latest_version);
  } catch (err) {
    // Silently handle errors - update check should never block the user
    log.debug("Update check failed (expected if offline)", err);
  }
}

// Set while an install runs, so a second click does not start another download
let isInstalling = false;

/** How long "Restarting…" stays on screen before the app restarts */
export const RESTART_DELAY_MS = 1500;

/**
 * Notification action for an available update: install in-app where the
 * platform supports it (macOS), otherwise open the release page.
 */
export function updateAction(info: UpdateInfo): NotificationAction {
  if (info.can_install) {
    return { label: "Install & restart", onClick: () => void installUpdate(info) };
  }
  return { label: "Download", url: info.download_url };
}

/** Show a notification right away; notify() only queues while another one is visible */
function showNow(...args: Parameters<typeof notify>): void {
  useNotificationStore.getState().dismiss();
  notify(...args);
}

function errorMessage(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) {
    return String(err.message);
  }
  return String(err);
}

const BYTES_PER_MB = 1024 * 1024;

/** Text of the notification shown while the update downloads */
export function downloadMessage(version: string, progress?: DownloadProgress): string {
  if (!progress) {
    return `Downloading update ${version}… HomeKaraoke restarts when it is ready.`;
  }
  const amount = progress.total
    ? `${Math.min(100, Math.floor((progress.downloaded / progress.total) * 100))}%`
    : `${(progress.downloaded / BYTES_PER_MB).toFixed(1)} MB`;
  return `Downloading update ${version}: ${amount}. HomeKaraoke restarts when it is ready.`;
}

/**
 * Download and install the update, then restart into it. On failure the user
 * keeps the current version and gets the release page link instead.
 */
export async function installUpdate(info: UpdateInfo): Promise<void> {
  if (isInstalling) {
    log.debug("Update install already in progress");
    showNow("info", `Update ${info.latest_version} is already downloading…`);
    return;
  }
  isInstalling = true;

  showNow("info", downloadMessage(info.latest_version));
  // Progress goes into the download notification. If it auto-hid during a slow
  // stretch, or another message replaced it, the next progress shows it again.
  let progressNotificationId = useNotificationStore.getState().current?.id;
  const onProgress = (progress: DownloadProgress) => {
    const message = downloadMessage(info.latest_version, progress);
    const updated =
      progressNotificationId !== undefined &&
      useNotificationStore.getState().update(progressNotificationId, message);
    if (!updated) {
      showNow("info", message);
      progressNotificationId = useNotificationStore.getState().current?.id;
    }
  };

  try {
    await updateService.install(onProgress);
  } catch (err) {
    log.error("Update install failed", err);
    showNow("error", `Could not install the update: ${errorMessage(err)}`, {
      label: "Download",
      url: info.download_url,
    });
    isInstalling = false;
    return;
  }

  log.info(`Update ${info.latest_version} installed, restarting`);
  showNow("success", `Update ${info.latest_version} installed. Restarting…`);
  await new Promise((resolve) => setTimeout(resolve, RESTART_DELAY_MS));

  try {
    await updateService.restart();
  } catch (err) {
    log.error("Restart after update failed", err);
    showNow("warning", "Update installed. Restart HomeKaraoke to use it.");
    isInstalling = false;
  }
}
