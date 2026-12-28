import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AppState, Platform } from "react-native";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { useQueryClient } from "@tanstack/react-query";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  formatCheckUnavailableReason,
  resolveAppUpdatePhase,
  resolveAppVariant,
  type AppUpdateCheck,
  type AppUpdatePhase,
  type AppUpdateRuntimeInfo,
} from "@workspace/native-core/lib/app-update";
import { confirmRestart } from "@workspace/native-core/lib/unsaved-work";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

type AppUpdateValue = {
  enabled: boolean;
  phase: AppUpdatePhase;
  /** The last check the user asked for; silent ones never show. */
  lastCheck: AppUpdateCheck;
  runtime: AppUpdateRuntimeInfo;
  check: () => Promise<void>;
  /** Asks first while a change or message is unsaved. */
  restart: () => void;
};

const AppUpdateContext = createContext<AppUpdateValue | null>(null);

export function useAppUpdate(): AppUpdateValue {
  const ctx = useContext(AppUpdateContext);
  if (!ctx) {
    throw new Error("useAppUpdate must be used within AppUpdateProvider");
  }
  return ctx;
}

function readRuntime(enabled: boolean): AppUpdateRuntimeInfo {
  const extra = Constants.expoConfig?.extra as { appVariant?: unknown } | undefined;
  const runtimeVersion = Updates.runtimeVersion;
  const configRuntime = Constants.expoConfig?.runtimeVersion;

  return {
    appVariant: resolveAppVariant(extra?.appVariant),
    appName: Constants.expoConfig?.name ?? "Solace",
    bundleId: Constants.expoConfig?.ios?.bundleIdentifier ?? null,
    updatesEnabled: enabled,
    channel: Updates.channel ?? null,
    runtimeVersion:
      (typeof runtimeVersion === "string" && runtimeVersion) ||
      (typeof configRuntime === "string" && configRuntime) ||
      null,
    updateId: Updates.updateId ?? null,
    createdAt: Updates.createdAt ?? null,
    isEmbeddedLaunch: Updates.isEmbeddedLaunch,
    executionEnvironment:
      Constants.executionEnvironment != null
        ? String(Constants.executionEnvironment)
        : null,
  };
}

/** Downloads anything newer; expo-updates starts it on the next cold launch by itself. */
async function downloadLatest(): Promise<AppUpdateCheck> {
  const result = await Updates.checkForUpdateAsync();
  if (!result.isAvailable && !result.isRollBackToEmbedded) {
    return { status: "current", note: formatCheckUnavailableReason(result.reason) };
  }
  await Updates.fetchUpdateAsync();
  return { status: "idle" };
}

function startUpdate({ colors }: ThemeTokens) {
  // The link that last opened the app outlives a reload and would be opened again.
  Linking.clearInitialURL();
  // reloadAsync rejects in Expo Go / Metro; Settings already explains that.
  Updates.reloadAsync({
    reloadScreenOptions: {
      backgroundColor: colors.background,
      spinner: { color: colors.mutedForeground, size: "small" },
      fade: true,
    },
  }).catch(() => undefined);
}

export function AppUpdateProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { theme } = useTheme();
  const { isRestarting, isDownloading, isUpdatePending } = Updates.useUpdates();
  const [lastCheck, setLastCheck] = useState<AppUpdateCheck>({ status: "idle" });
  const enabled = Updates.isEnabled && Platform.OS !== "web";
  const phase = resolveAppUpdatePhase({
    enabled,
    isRestarting,
    isDownloading,
    isUpdatePending,
  });
  const runtime = useMemo(() => readRuntime(enabled), [enabled]);

  const check = useCallback(async () => {
    if (!enabled) return;
    setLastCheck({ status: "checking" });
    setLastCheck(
      await downloadLatest().catch((): AppUpdateCheck => ({ status: "failed" })),
    );
  }, [enabled]);

  const restart = useCallback(() => {
    if (!enabled) return;
    confirmRestart(queryClient, () => startUpdate(theme));
  }, [enabled, queryClient, theme]);

  useEffect(() => {
    if (!enabled) return;
    // A silent check that fails is tried again on the next return.
    const download = () => downloadLatest().catch(() => undefined);
    download();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") download();
    });
    return () => subscription.remove();
  }, [enabled]);

  const value = useMemo<AppUpdateValue>(
    () => ({ enabled, phase, lastCheck, runtime, check, restart }),
    [enabled, phase, lastCheck, runtime, check, restart],
  );

  return (
    <AppUpdateContext.Provider value={value}>
      {children}
    </AppUpdateContext.Provider>
  );
}
