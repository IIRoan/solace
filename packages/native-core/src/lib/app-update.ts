export type AppUpdatePhase = "idle" | "downloading" | "ready" | "restarting";

export function resolveAppUpdatePhase(updates: {
  enabled: boolean;
  isRestarting: boolean;
  isDownloading: boolean;
  isUpdatePending: boolean;
}): AppUpdatePhase {
  if (!updates.enabled) return "idle";
  if (updates.isRestarting) return "restarting";
  if (updates.isUpdatePending) return "ready";
  return updates.isDownloading ? "downloading" : "idle";
}

export type AppVariant = "development" | "preview" | "production";

/** What the last check the user asked for found; `note` says why a newer update was not taken. */
export type AppUpdateCheck = {
  status: "idle" | "checking" | "current" | "failed";
  note?: string | null;
};

export type AppUpdateRuntimeInfo = {
  appVariant: AppVariant;
  /** Display name from the app config, e.g. "Calendar Dev" or "Solace Mail". */
  appName: string;
  bundleId: string | null;
  updatesEnabled: boolean;
  channel: string | null;
  runtimeVersion: string | null;
  updateId: string | null;
  createdAt: Date | null;
  isEmbeddedLaunch: boolean;
  executionEnvironment: string | null;
};

export function resolveAppVariant(value: unknown): AppVariant {
  if (value === "development" || value === "preview" || value === "production") {
    return value;
  }
  return "production";
}

export function getExpoUpdatesUrl(
  owner: string | undefined,
  slug: string | undefined,
): string | null {
  if (!owner || !slug) return null;
  return `https://expo.dev/accounts/${encodeURIComponent(owner)}/projects/${encodeURIComponent(slug)}/updates`;
}

export function formatChannelLabel(
  channel: string | null | undefined,
  appVariant?: AppVariant | null,
): string {
  const value = channel?.trim();
  if (value) return value.toUpperCase();
  if (appVariant === "development") return "DEVELOPMENT";
  return "LOCAL";
}

/** Store and TestFlight builds never name their release branch. */
export function visibleChannelLabel(
  channel: string | null | undefined,
  appVariant: AppVariant | null | undefined,
): string | null {
  return appVariant === "development"
    ? formatChannelLabel(channel, appVariant)
    : null;
}

export function formatUpdateId(id: string | null | undefined): string {
  if (!id) return "embedded";
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

export type AppUpdateRow = {
  label: string;
  detail: string | null;
  icon: "info" | "refresh-cw" | "check" | "alert-circle" | "download";
  busy: boolean;
};

/** The one line in Settings that says where updating stands and what a tap does. */
export function describeAppUpdate(
  enabled: boolean,
  phase: AppUpdatePhase,
  check: AppUpdateCheck,
): AppUpdateRow {
  if (!enabled) {
    return { label: "Updates are off in this build", detail: "Tap to see why.", icon: "info", busy: false };
  }
  if (phase === "restarting") {
    return { label: "Restarting…", detail: null, icon: "refresh-cw", busy: true };
  }
  if (phase === "ready") {
    return {
      label: "Restart to update",
      detail: "Or do nothing. It starts the next time the app launches.",
      icon: "refresh-cw",
      busy: false,
    };
  }
  if (phase === "downloading") {
    return { label: "Downloading update…", detail: null, icon: "download", busy: true };
  }
  switch (check.status) {
    case "checking":
      return { label: "Checking for updates…", detail: null, icon: "download", busy: true };
    case "current":
      return { label: "You're up to date", detail: check.note ?? null, icon: "check", busy: false };
    case "failed":
      return {
        label: "Couldn't update",
        detail: "Check your connection, then tap to try again.",
        icon: "alert-circle",
        busy: false,
      };
    case "idle":
      return {
        label: "Check for updates",
        detail: "Updates install on their own.",
        icon: "download",
        busy: false,
      };
  }
}

export function jsSourceLabel(info: AppUpdateRuntimeInfo): string {
  if (info.executionEnvironment === "storeClient") return "Expo Go";
  if (!info.updatesEnabled) return "Metro bundler";
  if (info.isEmbeddedLaunch) return "Embedded binary";
  return "EAS Update";
}

export function updateDiagnosticsTitle(info: AppUpdateRuntimeInfo): string {
  if (info.appVariant === "development") return info.appName;
  if (!info.updatesEnabled) return "Updates off";
  return "App update";
}

export function updateDiagnosticsBody(info: AppUpdateRuntimeInfo): string {
  const channel = visibleChannelLabel(info.channel, info.appVariant);
  const lines = [
    info.appVariant === "development"
      ? `This binary is ${info.appName}${info.bundleId ? ` (\`${info.bundleId}\`)` : ""}.`
      : `This is the production ${info.appName} binary.`,
    "",
    ...(channel ? [`Channel: ${channel}`] : []),
    `Runtime: ${info.runtimeVersion?.trim() || "unknown"}`,
    `Update: ${formatUpdateId(info.updateId)}`,
    `Published: ${info.createdAt ? formatUpdateStamp(info.createdAt) : jsSourceLabel(info)}`,
    `Source: ${jsSourceLabel(info)}`,
  ];

  if (!info.updatesEnabled) {
    lines.push("");
    if (info.executionEnvironment === "storeClient") {
      lines.push(
        `Expo Go cannot install ${info.appName} OTAs. Use a production or development build.`,
      );
    } else if (info.appVariant === "development") {
      lines.push(
        `EAS Updates are off while Metro is serving JavaScript. Quit the bundler and open ${info.appName} from the home screen to receive OTAs on the development channel.`,
      );
    } else {
      lines.push(
        "EAS Updates are off in this session. The embedded bundle stays loaded.",
      );
    }
  } else if (info.appVariant === "development") {
    lines.push("");
    lines.push(
      "Checks use the development EAS channel. A matching native fingerprint is required.",
    );
  }

  return lines.join("\n");
}

/** Null when there simply is nothing newer. */
export function formatCheckUnavailableReason(
  reason: string | undefined,
): string | null {
  switch (reason) {
    case "updateRejectedBySelectionPolicy":
      return "There is a newer update, but it does not fit this version of the app.";
    case "updatePreviouslyFailed":
      return "There is a newer update, but it did not start on this device.";
    case "rollbackRejectedBySelectionPolicy":
    case "rollbackNoEmbeddedConfiguration":
      return "The last update was withdrawn, but this version of the app cannot go back.";
    default:
      return null;
  }
}

export function formatUpdateStamp(value: Date | null | undefined): string {
  if (!value) return "Embedded build";
  try {
    return value.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return value.toISOString();
  }
}
