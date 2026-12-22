import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { COOKIE_STORE_KEY } from "./auth-storage-keys";
import { AUTH_STORAGE_PREFIX, SECURE_STORE_KEYS } from "./constants";
import {
  DEVICE_ONLY,
  setChunkedSecureValueClass,
  setDeviceKeyClass,
  setSecureItemClass,
} from "./secure-store-chunked";

const INSTALL_FILE = "solace-installed";

const DEVICE_ONLY_VALUES = [
  COOKIE_STORE_KEY,
  `${AUTH_STORAGE_PREFIX}_session_data`,
  SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT,
  SECURE_STORE_KEYS.E2EE_EVENT_CONTENT_BOUND,
  SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS,
  SECURE_STORE_KEYS.SEARCH_INDEX_KEY,
  SECURE_STORE_KEYS.SEARCH_INDEX_ENABLED,
  SECURE_STORE_KEYS.PUSH_TOKEN,
  SECURE_STORE_KEYS.MAIL_DISPLAY_SETTINGS,
  SECURE_STORE_KEYS.MAIL_COMPOSE_SETTINGS,
  SECURE_STORE_KEYS.MAIL_LIST_SETTINGS,
  SECURE_STORE_KEYS.HIDDEN_MAILBOX_IDS,
];

let reinstalled = false;

/** Runs before anything else uses the keychain: gives items of older versions their class once, and notices a reinstall. */
export function prepareKeychain(): void {
  if (Platform.OS !== "ios") return;
  try {
    const sorted = SecureStore.getItem(SECURE_STORE_KEYS.KEYCHAIN_SORTED);
    const installFile = new File(Paths.document, INSTALL_FILE);
    if (installFile.exists) {
      if (sorted === "1") return;
    } else if (sorted) {
      // The item is only written once the file exists, so the file went with a deleted app; an update has neither.
      reinstalled = Paths.document.exists;
      return;
    } else {
      installFile.create();
      if (!installFile.exists) return;
    }

    for (const key of DEVICE_ONLY_VALUES) {
      setChunkedSecureValueClass(key, DEVICE_ONLY);
    }
    let part = 0;
    while (
      setSecureItemClass(
        `${SECURE_STORE_KEYS.MAIL_VAULT_PGP_KEY_PART}${part}`,
        DEVICE_ONLY,
      )
    )
      part += 1;
    setSecureItemClass(SECURE_STORE_KEYS.MAIL_VAULT_PGP_KEY_COUNT, DEVICE_ONLY);
    const heldByEnvelope = Boolean(
      SecureStore.getItem(SECURE_STORE_KEYS.E2EE_ENVELOPE_SALT),
    );
    if (setDeviceKeyClass(heldByEnvelope)) {
      SecureStore.setItem(SECURE_STORE_KEYS.KEYCHAIN_SORTED, "1", DEVICE_ONLY);
    }
  } catch {
    // Never block app startup; every item still has its value and the next start sorts again.
  }
}

/** iOS keeps the keychain of a deleted app, so its session and keys must be wiped before a reinstalled app uses them. */
export function isReinstalled(): boolean {
  return reinstalled;
}

/** Called after the wipe, so one cut short runs again at the next start. */
export async function finishReinstall(): Promise<void> {
  await SecureStore.deleteItemAsync(SECURE_STORE_KEYS.KEYCHAIN_SORTED);
  reinstalled = false;
  prepareKeychain();
}
