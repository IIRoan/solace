import type { ExpoConfig } from "expo/config";
import settings from "./expo-apps.json" with { type: "json" };

type NativeAppId = keyof typeof settings.apps;
type AppIdentity = (typeof settings.apps)[NativeAppId] & {
  legacyDevelopmentScheme?: string;
  reactCompiler?: boolean;
};
type Environment = Readonly<Record<string, string | undefined>>;

function getPasskeyAssociatedDomain(origin: string | null | undefined) {
  if (!origin) return null;
  try {
    const hostname = new URL(origin).hostname.trim().toLowerCase();
    if (!hostname || hostname === "localhost" || hostname.includes(":"))
      return null;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return null;
    return hostname;
  } catch {
    return null;
  }
}

export function createNativeExpoConfig(
  app: NativeAppId,
  environment: Environment = process.env,
): ExpoConfig {
  const identity: AppIdentity = settings.apps[app];
  if (!identity) throw new Error("Unknown native app configuration");
  const runtimeOverride = environment.EAS_UPDATE_RUNTIME_VERSION?.trim();
  if (runtimeOverride && runtimeOverride !== settings.version) {
    throw new Error(
      "Notification preview security requires a matching native runtime; publish older runtimes from their matching release checkout",
    );
  }
  const variant = environment.APP_VARIANT ?? "production";
  if (!["development", "preview", "production"].includes(variant)) {
    throw new Error("APP_VARIANT must be development, preview or production");
  }
  const isDev = variant === "development";
  const isE2e = environment.SOLACE_E2E === "1";
  if (isE2e) {
    const testApi = new URL(environment.EXPO_PUBLIC_API_URL || "about:blank");
    if (
      variant !== "preview" ||
      environment.SOLACE_ENV_SOURCE === "eas" ||
      testApi.protocol !== "http:" ||
      !["localhost", "127.0.0.1"].includes(testApi.hostname) ||
      testApi.username ||
      testApi.password
    )
      throw new Error(
        "E2E builds require preview, a loopback API and local build configuration",
      );
  }
  const bundleIdentifier = `${identity.bundleIdentifier}${isE2e ? ".e2e" : isDev ? ".dev" : ""}`;
  const projectId = environment.EXPO_PROJECT_ID?.trim() || identity.projectId;
  const owner = environment.EXPO_OWNER?.trim() || settings.owner;
  const slug = environment.EXPO_PROJECT_SLUG?.trim() || identity.slug;
  const fromEas = environment.SOLACE_ENV_SOURCE === "eas";
  const apiUrl = fromEas
    ? environment.SOLACE_API_URL
    : environment.EXPO_PUBLIC_API_URL || environment.SOLACE_API_URL;
  const appUrl = fromEas
    ? environment.SOLACE_APP_URL || null
    : environment.EXPO_PUBLIC_APP_URL ||
      environment.NEXT_PUBLIC_APP_URL ||
      environment.SOLACE_APP_URL ||
      null;
  const passkeyOrigin = fromEas
    ? appUrl
    : environment.PASSKEY_ORIGIN || environment.NEXT_PUBLIC_APP_URL || appUrl;
  const associatedDomainsEnabled =
    (fromEas
      ? environment.SOLACE_ENABLE_IOS_ASSOCIATED_DOMAINS
      : environment.EXPO_ENABLE_IOS_ASSOCIATED_DOMAINS ||
        environment.SOLACE_ENABLE_IOS_ASSOCIATED_DOMAINS) === "true";
  const associatedDomain = associatedDomainsEnabled
    ? getPasskeyAssociatedDomain(passkeyOrigin)
    : null;
  const notificationExtension = {
    targetName: settings.notificationExtensionTargetName,
    bundleIdentifier: `${bundleIdentifier}.${settings.notificationExtensionBundleSuffix}`,
    appGroup: `group.${bundleIdentifier}`,
    keychainService: settings.notificationKeychainService,
  };
  const developmentScheme = `${identity.scheme}-dev`;
  const scheme = isDev
    ? identity.legacyDevelopmentScheme
      ? [developmentScheme, identity.legacyDevelopmentScheme]
      : developmentScheme
    : identity.scheme;
  const complianceCode =
    environment.SOLACE_IOS_ENCRYPTION_COMPLIANCE_CODE?.trim();
  if (complianceCode && !settings.iosUsesNonExemptEncryption) {
    throw new Error(
      "SOLACE_IOS_ENCRYPTION_COMPLIANCE_CODE requires iosUsesNonExemptEncryption: true",
    );
  }
  const devClient: [string, object] = [
    "expo-dev-client",
    { addGeneratedScheme: true },
  ];

  return {
    name: isDev ? identity.developmentName : identity.name,
    slug,
    version: settings.version,
    orientation: "portrait",
    icon: isDev ? "./assets/icon-dev.png" : "./assets/icon.png",
    scheme,
    userInterfaceStyle: "automatic",
    runtimeVersion: runtimeOverride || {
      policy: "appVersion",
    },
    updates: {
      enabled: !isE2e,
      // The app checks by itself; this only lets a launch that crashed fetch a fixed update.
      checkAutomatically: "ON_ERROR_RECOVERY",
      fallbackToCacheTimeout: 0,
      url: `https://u.expo.dev/${projectId}`,
    },
    ios: {
      supportsTablet: settings.iosSupportsTablet,
      bundleIdentifier,
      buildNumber: String(settings.initialBuildNumber),
      infoPlist: {
        ITSAppUsesNonExemptEncryption: settings.iosUsesNonExemptEncryption,
        ...(isE2e
          ? { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } }
          : {}),
        ...(complianceCode
          ? { ITSEncryptionExportComplianceCode: complianceCode }
          : {}),
      },
      privacyManifests: {
        NSPrivacyTracking: false,
        NSPrivacyTrackingDomains: [],
      },
      ...(associatedDomain
        ? { associatedDomains: [`webcredentials:${associatedDomain}`] }
        : {}),
    },
    android: {
      package: bundleIdentifier,
      versionCode: settings.initialBuildNumber,
      adaptiveIcon: {
        foregroundImage: isDev
          ? "./assets/adaptive-icon-dev.png"
          : "./assets/adaptive-icon.png",
        backgroundColor: "#2d2d2d",
      },
    },
    plugins: [
      "expo-router",
      ...(isDev ? [devClient] : []),
      // No Face ID use (passkeys use the system prompt); drops Expo's generic purpose string, which App Review rejects.
      ["expo-secure-store", { faceIDPermission: false }],
      "expo-notifications",
      [
        "expo-splash-screen",
        {
          image: isDev
            ? "./assets/splash-icon-dev.png"
            : "./assets/splash-icon.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: "#fafafa",
          dark: { backgroundColor: "#111111" },
        },
      ],
      "expo-updates",
      "expo-sharing",
      [
        "expo-image-picker",
        {
          photosPermission:
            "Solace uses your photo library only when you choose a profile picture.",
          cameraPermission: false,
          microphonePermission: false,
        },
      ],
      "expo-status-bar",
      "react-native-quick-crypto",
      [
        "../../packages/native-core/plugins/notification-service-extension/index.cts",
        {
          appGroup: notificationExtension.appGroup,
          keychainService: notificationExtension.keychainService,
          deploymentTarget: settings.iosDeploymentTarget,
        },
      ],
      "expo-web-browser",
      [
        "expo-build-properties",
        {
          ios: { deploymentTarget: settings.iosDeploymentTarget },
          ...(isE2e ? { android: { usesCleartextTraffic: true } } : {}),
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
      ...(identity.reactCompiler ? { reactCompiler: true } : {}),
      autolinkingModuleResolution: true,
    },
    owner,
    extra: {
      eas: {
        projectId,
        build: {
          experimental: {
            ios: {
              appExtensions: [
                {
                  targetName: notificationExtension.targetName,
                  bundleIdentifier: notificationExtension.bundleIdentifier,
                  entitlements: {
                    "com.apple.security.application-groups": [
                      notificationExtension.appGroup,
                    ],
                  },
                },
              ],
            },
          },
        },
      },
      appVariant: variant,
      notificationExtension: {
        appGroup: notificationExtension.appGroup,
        keychainService: notificationExtension.keychainService,
      },
      runtimeEnvironment: {
        apiUrl: apiUrl || settings.developmentApiUrl,
        appUrl,
      },
    },
  };
}

export function validateNativeBuildEnvironment(
  environment: Environment = process.env,
) {
  if (!environment.SOLACE_API_URL?.trim()) {
    throw new Error("SOLACE_API_URL is required for EAS builds and updates");
  }
  if (
    environment.APP_VARIANT !== "development" &&
    !environment.SOLACE_APP_URL?.trim()
  ) {
    throw new Error("SOLACE_APP_URL is required for preview and production");
  }
}

if (process.argv.includes("--check-environment")) {
  validateNativeBuildEnvironment();
}
