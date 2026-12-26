import * as SecureStore from "expo-secure-store";
import { SECURE_STORE_KEYS } from "@workspace/native-core/lib/constants";
import { DEVICE_ONLY } from "@workspace/native-core/lib/secure-store-chunked";
import {
  parseHiddenMailboxIds,
  serializeHiddenMailboxIds,
} from "@workspace/calendar-core";

export async function loadHiddenMailboxIds(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(
    SECURE_STORE_KEYS.HIDDEN_MAILBOX_IDS,
  );
  return parseHiddenMailboxIds(raw);
}

export async function saveHiddenMailboxIds(ids: string[]): Promise<void> {
  await SecureStore.setItemAsync(
    SECURE_STORE_KEYS.HIDDEN_MAILBOX_IDS,
    serializeHiddenMailboxIds(ids),
    DEVICE_ONLY,
  );
}

export async function clearHiddenMailboxIds(): Promise<void> {
  await SecureStore.deleteItemAsync(SECURE_STORE_KEYS.HIDDEN_MAILBOX_IDS);
}
