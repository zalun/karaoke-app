import { Channel, invoke } from "@tauri-apps/api/core";

export interface UpdateInfo {
  latest_version: string;
  current_version: string;
  update_available: boolean;
  release_url: string;
  download_url: string;
  release_name?: string;
  /** Whether this platform installs updates in-app (macOS only) */
  can_install: boolean;
}

/** Download progress of an update; `total` is null when the server does not report the size */
export interface DownloadProgress {
  downloaded: number;
  total: number | null;
}

export const updateService = {
  async checkForUpdate(): Promise<UpdateInfo> {
    return invoke<UpdateInfo>("update_check");
  },

  /**
   * Download, verify and install the latest release; takes effect after restart().
   * `onProgress` gets the download progress, about once per percent.
   */
  async install(onProgress: (progress: DownloadProgress) => void): Promise<void> {
    const channel = new Channel<DownloadProgress>();
    channel.onmessage = onProgress;
    return invoke("update_install", { onProgress: channel });
  },

  async restart(): Promise<void> {
    return invoke("update_restart");
  },
};
