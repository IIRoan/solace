export type RuntimeKind =
  | "expo-go"
  | "expo-native"
  | "expo-web"
  | "nextjs"
  | "browser"
  | "node";

export type RuntimeExecution = "browser" | "native" | "server";
export type RuntimePlatform = "web" | "ios" | "android" | "server" | "unknown";

export interface RuntimeDetectionInput {
  nextRuntime?: string | null;
  platformOs?: string | null;
  expoExecutionEnvironment?: string | null;
  expoAppOwnership?: string | null;
  userAgent?: string | null;
  hasWindow?: boolean;
  hasDocument?: boolean;
  hasNavigator?: boolean;
  hasNextDocumentRoot?: boolean;
}

export interface RuntimeInfo {
  kind: RuntimeKind;
  framework: "expo" | "nextjs" | "web" | "node";
  execution: RuntimeExecution;
  platform: RuntimePlatform;
  isBrowser: boolean;
  isNative: boolean;
  isServer: boolean;
  isWeb: boolean;
  isExpo: boolean;
  isExpoWeb: boolean;
  isExpoNative: boolean;
  isExpoGo: boolean;
  isNextJs: boolean;
}

export interface SupportsSubtleCryptoOptions {
  runtime?: RuntimeInfo;
  runtimeHints?: RuntimeDetectionInput;
  cryptoRef?: {
    subtle?: SubtleCrypto | null;
  } | null;
}

function getProcessEnv(name: string): string | undefined {
  if (typeof process === "undefined" || !process.env) {
    return undefined;
  }

  return process.env[name];
}

function normalizePlatform(value?: string | null): RuntimePlatform | undefined {
  switch (value?.trim().toLowerCase()) {
    case "web":
      return "web";
    case "ios":
      return "ios";
    case "android":
      return "android";
    default:
      return undefined;
  }
}

function getNavigatorProduct(): string | undefined {
  if (typeof navigator === "undefined") {
    return undefined;
  }

  return navigator.product;
}

function hasNextWindowData(hasWindow: boolean): boolean {
  if (!hasWindow) {
    return false;
  }

  const nextWindow = window as Window & { __NEXT_DATA__?: unknown };
  return typeof nextWindow.__NEXT_DATA__ !== "undefined";
}

function hasNextRoot(hasDocument: boolean, input?: boolean): boolean {
  if (typeof input === "boolean") {
    return input;
  }

  if (!hasDocument) {
    return false;
  }

  return Boolean(document.getElementById("__next"));
}

function createRuntimeInfo(
  kind: RuntimeKind,
  framework: RuntimeInfo["framework"],
  execution: RuntimeExecution,
  platform: RuntimePlatform,
): RuntimeInfo {
  return {
    kind,
    framework,
    execution,
    platform,
    isBrowser: execution === "browser",
    isNative: execution === "native",
    isServer: execution === "server",
    isWeb: platform === "web",
    isExpo: framework === "expo",
    isExpoWeb: kind === "expo-web",
    isExpoNative: kind === "expo-native",
    isExpoGo: kind === "expo-go",
    isNextJs: kind === "nextjs",
  };
}

export function detectRuntime(input: RuntimeDetectionInput = {}): RuntimeInfo {
  const hasWindow = input.hasWindow ?? typeof window !== "undefined";
  const hasDocument = input.hasDocument ?? typeof document !== "undefined";
  const hasNavigator = input.hasNavigator ?? typeof navigator !== "undefined";

  const nextRuntime = input.nextRuntime ?? getProcessEnv("NEXT_RUNTIME");
  const platformOs = normalizePlatform(
    input.platformOs ?? getProcessEnv("EXPO_OS"),
  );
  const expoExecutionEnvironment =
    input.expoExecutionEnvironment?.trim() || undefined;
  const expoAppOwnership = input.expoAppOwnership?.trim() || undefined;
  const navigatorProduct = hasNavigator ? getNavigatorProduct() : undefined;

  if (platformOs === "web") {
    return createRuntimeInfo("expo-web", "expo", "browser", "web");
  }

  if (
    platformOs === "ios" ||
    platformOs === "android" ||
    navigatorProduct === "ReactNative"
  ) {
    const nativePlatform = platformOs ?? "unknown";

    if (
      expoExecutionEnvironment === "storeClient" ||
      expoAppOwnership === "expo"
    ) {
      return createRuntimeInfo("expo-go", "expo", "native", nativePlatform);
    }

    return createRuntimeInfo("expo-native", "expo", "native", nativePlatform);
  }

  if (
    nextRuntime ||
    hasNextRoot(hasDocument, input.hasNextDocumentRoot) ||
    hasNextWindowData(hasWindow)
  ) {
    return createRuntimeInfo(
      "nextjs",
      "nextjs",
      hasWindow || hasDocument ? "browser" : "server",
      hasWindow || hasDocument ? "web" : "server",
    );
  }

  if (hasWindow || hasDocument) {
    return createRuntimeInfo("browser", "web", "browser", "web");
  }

  return createRuntimeInfo("node", "node", "server", "server");
}

export function getRuntimeDisplayName(
  runtime: RuntimeInfo = detectRuntime(),
): string {
  switch (runtime.kind) {
    case "expo-go":
      return "Expo Go";
    case "expo-native":
      return "Expo native";
    case "expo-web":
      return "Expo web";
    case "nextjs":
      return "Next.js";
    case "browser":
      return "Browser";
    case "node":
      return "Node.js";
  }
}

function getGlobalCrypto() {
  if (typeof globalThis === "undefined") {
    return undefined;
  }

  return (globalThis as typeof globalThis & { crypto?: Crypto }).crypto;
}

export function supportsSubtleCrypto(
  options: SupportsSubtleCryptoOptions = {},
): boolean {
  const runtime = options.runtime ?? detectRuntime(options.runtimeHints);

  if (runtime.isServer || runtime.isExpoGo) {
    return false;
  }

  const cryptoRef = options.cryptoRef ?? getGlobalCrypto();
  return Boolean(cryptoRef?.subtle);
}

export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charAt(end - 1) === "/") end -= 1;
  return value.slice(0, end);
}
