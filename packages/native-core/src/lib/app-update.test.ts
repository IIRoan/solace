import { describe, expect, it } from "@jest/globals";
import {
  describeAppUpdate,
  formatChannelLabel,
  formatCheckUnavailableReason,
  formatUpdateId,
  formatUpdateStamp,
  getExpoUpdatesUrl,
  jsSourceLabel,
  resolveAppUpdatePhase,
  resolveAppVariant,
  updateDiagnosticsBody,
  updateDiagnosticsTitle,
  visibleChannelLabel,
  type AppUpdateRuntimeInfo,
} from "./app-update";

const base = {
  enabled: true,
  isRestarting: false,
  isDownloading: false,
  isUpdatePending: false,
};

describe("getExpoUpdatesUrl", () => {
  it.each([
    { app: "Solace Calendar", slug: "solace-calendar" },
    { app: "Solace Mail", slug: "solace-mail" },
  ])(
    "opens the configured project for $app",
    ({ slug }) => {
      expect(getExpoUpdatesUrl("astralgrove", slug)).toBe(
        `https://expo.dev/accounts/astralgrove/projects/${slug}/updates`,
      );
    },
  );

  it("uses the configured Expo owner", () => {
    expect(getExpoUpdatesUrl("another-owner", "solace-calendar")).toBe(
      "https://expo.dev/accounts/another-owner/projects/solace-calendar/updates",
    );
  });

  it.each([
    [undefined, "solace-calendar"],
    ["astralgrove", undefined],
    ["", "solace-calendar"],
    ["astralgrove", ""],
  ])("omits the link when config is missing", (owner, slug) => {
    expect(getExpoUpdatesUrl(owner, slug)).toBeNull();
  });
});

describe("resolveAppUpdatePhase", () => {
  it("follows an update from download to restart", () => {
    expect(resolveAppUpdatePhase(base)).toBe("idle");
    expect(resolveAppUpdatePhase({ ...base, isDownloading: true })).toBe("downloading");
    expect(resolveAppUpdatePhase({ ...base, isUpdatePending: true })).toBe("ready");
    expect(
      resolveAppUpdatePhase({ ...base, isUpdatePending: true, isRestarting: true }),
    ).toBe("restarting");
  });

  it("keeps a downloaded update ready while a newer one downloads", () => {
    expect(
      resolveAppUpdatePhase({ ...base, isUpdatePending: true, isDownloading: true }),
    ).toBe("ready");
  });

  it("stays idle when updates are disabled", () => {
    expect(
      resolveAppUpdatePhase({ ...base, enabled: false, isUpdatePending: true }),
    ).toBe("idle");
  });
});

describe("describeAppUpdate", () => {
  const label = (...args: Parameters<typeof describeAppUpdate>) =>
    describeAppUpdate(...args).label;

  it("puts what the update is doing before the last check", () => {
    expect(label(false, "ready", { status: "idle" })).toBe("Updates are off in this build");
    expect(label(true, "ready", { status: "current" })).toBe("Restart to update");
    expect(label(true, "downloading", { status: "checking" })).toBe("Downloading update…");
    expect(label(true, "restarting", { status: "idle" })).toBe("Restarting…");
  });

  it("reports the check the user asked for", () => {
    expect(label(true, "idle", { status: "idle" })).toBe("Check for updates");
    expect(label(true, "idle", { status: "checking" })).toBe("Checking for updates…");
    expect(label(true, "idle", { status: "failed" })).toBe("Couldn't update");
    expect(describeAppUpdate(true, "idle", { status: "current", note: null })).toMatchObject({
      label: "You're up to date",
      detail: null,
    });
    expect(
      describeAppUpdate(true, "idle", { status: "current", note: "Why not." }).detail,
    ).toBe("Why not.");
  });

  it("spins only while something is running", () => {
    expect(describeAppUpdate(true, "downloading", { status: "idle" }).busy).toBe(true);
    expect(describeAppUpdate(true, "ready", { status: "checking" }).busy).toBe(false);
  });
});

describe("update labels", () => {
  it("formats channel, id and date", () => {
    expect(formatChannelLabel("testing")).toBe("TESTING");
    expect(formatChannelLabel(null)).toBe("LOCAL");
    expect(formatChannelLabel(null, "development")).toBe("DEVELOPMENT");
    expect(formatChannelLabel("master")).toBe("MASTER");
    expect(formatUpdateId("abcdefghijklmnop")).toBe("abcdefgh…");
    expect(formatUpdateId("short")).toBe("short");
    expect(formatUpdateStamp(null)).toBe("Embedded build");
  });
});

describe("store builds hide the release channel", () => {
  const storeBuild: AppUpdateRuntimeInfo = {
    appVariant: "production",
    appName: "Solace Calendar",
    bundleId: "onl.solace.calendar",
    updatesEnabled: true,
    channel: "master",
    runtimeVersion: "1.0.4",
    updateId: null,
    createdAt: null,
    isEmbeddedLaunch: true,
    executionEnvironment: "standalone",
  };

  it.each(["production", "preview"] as const)(
    "names no channel in %s builds",
    (appVariant) => {
      expect(visibleChannelLabel("testing", appVariant)).toBeNull();
      expect(
        updateDiagnosticsBody({ ...storeBuild, appVariant }),
      ).not.toMatch(/channel|master/i);
    },
  );

  it("keeps the channel in development builds", () => {
    expect(visibleChannelLabel("development", "development")).toBe(
      "DEVELOPMENT",
    );
  });

});

describe("development diagnostics", () => {
  const metroDev: AppUpdateRuntimeInfo = {
    appVariant: "development",
    appName: "Calendar Dev",
    bundleId: "onl.solace.calendar.dev",
    updatesEnabled: false,
    channel: null,
    runtimeVersion: "abc123",
    updateId: null,
    createdAt: null,
    isEmbeddedLaunch: true,
    executionEnvironment: "bare",
  };

  it("names the dev app and Metro as the JS source", () => {
    expect(resolveAppVariant("development")).toBe("development");
    expect(jsSourceLabel(metroDev)).toBe("Metro bundler");
    expect(updateDiagnosticsTitle(metroDev)).toBe("Calendar Dev");
    expect(updateDiagnosticsBody(metroDev)).toContain("onl.solace.calendar.dev");
    expect(updateDiagnosticsBody(metroDev)).toContain("Quit the bundler");
    expect(formatChannelLabel(metroDev.channel, metroDev.appVariant)).toBe(
      "DEVELOPMENT",
    );
  });

  it("explains only a newer update that was not taken", () => {
    expect(formatCheckUnavailableReason("noUpdateAvailableOnServer")).toBeNull();
    // A store build made after the last published update gets this one.
    expect(formatCheckUnavailableReason("updateRejectedBySelectionPolicy")).toBeNull();
    expect(formatCheckUnavailableReason("updatePreviouslyFailed")).toContain("did not start");
  });
});
