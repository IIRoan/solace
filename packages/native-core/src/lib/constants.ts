import Constants from "expo-constants";
import settings from "../../expo-apps.json";
import { getNativeRuntimeEnvironment } from "./native-environment";

function firstScheme(scheme: unknown): string | null {
  if (typeof scheme === "string" && scheme.length > 0) {
    return scheme;
  }

  if (
    Array.isArray(scheme) &&
    typeof scheme[0] === "string" &&
    scheme[0].length > 0
  ) {
    return scheme[0];
  }

  return null;
}

export const CALENDAR_SCHEME = settings.apps.calendar.scheme;

/** Canonical deep-link scheme from this binary's Expo config. */
export const APP_SCHEME =
  firstScheme(Constants.expoConfig?.scheme) ?? CALENDAR_SCHEME;
export const AUTH_STORAGE_PREFIX = "solace";

/** Debugging tools ship only in development builds; App Review treats them as unfinished features. */
export const SHOW_DEBUG_TOOLS =
  Constants.expoConfig?.extra?.appVariant === "development";

const runtimeEnvironment = getNativeRuntimeEnvironment();
export const API_BASE_URL = runtimeEnvironment.apiUrl;
export const APP_BASE_URL = runtimeEnvironment.appUrl;

/** The encrypted search index, in the cache root. */
export const TITLE_INDEX_FILE = "solace-private-title-index.json";

/** Secure-store keys used throughout the app. */
export const SECURE_STORE_KEYS = {
  E2EE_DEVICE_ID: "E2EE_DEVICE_ID",
  E2EE_PRIVATE_KEY: "E2EE_PRIVATE_KEY",
  /** This device's own copy of its wrapped keys, so the server cannot hand it a different account key. */
  E2EE_DEVICE_KEYS: "E2EE_DEVICE_KEYS",
  /** Salt of the password envelope known to hold this device's account key; without it sign-out keeps the key. */
  E2EE_ENVELOPE_SALT: "E2EE_ENVELOPE_SALT",
  /** User id whose events are all bound to their row ids, so unbound event content is refused; cleared on sign-out. */
  E2EE_EVENT_CONTENT_BOUND: "E2EE_EVENT_CONTENT_BOUND",
  E2EE_RETAINED_CONTENT_PROGRESS: "E2EE_RETAINED_CONTENT_PROGRESS",
  /** User id of an account created on this device that was not yet offered a recovery kit; cleared on sign-out. */
  NEW_ACCOUNT_USER_ID: "NEW_ACCOUNT_USER_ID",
  PUSH_TOKEN: "PUSH_TOKEN",
  /** Login password older versions stored; only ever deleted. */
  MAIL_VAULT_PASSWORD: "MAIL_VAULT_PASSWORD",
  /** Backend-precomputed argon2id vault key (32 bytes, base64url), avoiding a JS-thread KDF; cleared on sign-out. */
  MAIL_VAULT_DERIVED_KEY: "MAIL_VAULT_DERIVED_KEY",
  /** Chunk count for the cached PGP key (1 800-char chunks under SecureStore's 2 KB limit); cleared on sign-out. */
  MAIL_VAULT_PGP_KEY_COUNT: "MAIL_VAULT_PGP_KEY_COUNT",
  /** Chunk prefix for the passphrase-free armored key, so later sessions skip the ~14 s S2K derivation on Hermes. */
  MAIL_VAULT_PGP_KEY_PART: "MAIL_VAULT_PGP_KEY_PART_",
  HIDDEN_MAILBOX_IDS: "HIDDEN_MAILBOX_IDS",
  /** Reader remote-content policy and trusted senders. Cleared on sign-out. */
  MAIL_DISPLAY_SETTINGS: "MAIL_DISPLAY_SETTINGS",
  /** Compose preferences (plain text, signature, attachment reminder). Cleared on sign-out. */
  MAIL_COMPOSE_SETTINGS: "MAIL_COMPOSE_SETTINGS",
  /** Message list density, read delay, and undo duration. Cleared on sign-out. */
  MAIL_LIST_SETTINGS: "MAIL_LIST_SETTINGS",
  SEARCH_INDEX_KEY: "SEARCH_INDEX_KEY",
  /** AES-GCM key for the on-device mailbox snapshot. Cleared on sign-out. */
  MAIL_OFFLINE_CACHE_KEY: "MAIL_OFFLINE_CACHE_KEY",
  MAIL_TRUST_ESTABLISHMENT: "MAIL_TRUST_ESTABLISHMENT",
  SEARCH_INDEX_ENABLED: "SEARCH_INDEX_ENABLED",
  /** Set once every item has its keychain class and the install file exists; outlives an uninstall, which the file does not. */
  KEYCHAIN_SORTED: "KEYCHAIN_SORTED",
} as const;
