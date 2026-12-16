/** Label definitions ({ id, name, color }) live in the encrypted vault; assignments are `keywords/label:<id>`. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import * as ExpoCrypto from "expo-crypto";
import {
  MAIL_LABEL_PRESET_COLORS,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  ensureVaultLoaded,
  getVaultLabels,
  isVaultLoaded,
  saveVaultLabels,
} from "./mail-crypto";
import type { MailRuntime } from "./mail-runtime";
import type { LabelDef } from "./types";

/** @deprecated Legacy on-device store — migrated into the vault on first unlock. */
const LEGACY_STORAGE_KEY = "mail_labels_v1";

const NO_LABELS: LabelDef[] = [];

/** Same palette as web, so a label keeps its color whichever client created it. */
export const LABEL_COLOR_OPTIONS = MAIL_LABEL_PRESET_COLORS.map(
  ({ hex, label }) => ({ value: hex, label }),
);

export { getAllMessageLabels, getMessageLabels } from "@workspace/calendar-core";

function isLabelDef(value: unknown): value is LabelDef {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.color === "string"
  );
}

async function loadLegacyLocalLabels(): Promise<LabelDef[]> {
  try {
    const raw = await SecureStore.getItemAsync(LEGACY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isLabelDef) : [];
  } catch {
    return [];
  }
}

async function clearLegacyLocalLabels(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(LEGACY_STORAGE_KEY);
  } catch {
    // Non-fatal
  }
}

function mergeLabelsById(...groups: LabelDef[][]): LabelDef[] {
  const byId = new Map<string, LabelDef>();
  for (const group of groups) {
    for (const label of group) {
      byId.set(label.id, label);
    }
  }
  return Array.from(byId.values());
}

async function migrateLegacyLabelsIntoVault(
  vaultLabels: LabelDef[],
): Promise<LabelDef[]> {
  const legacy = await loadLegacyLocalLabels();
  if (legacy.length === 0) return vaultLabels;

  const merged = mergeLabelsById(vaultLabels, legacy);
  const saved =
    merged.length !== vaultLabels.length
      ? await saveVaultLabels((current) => mergeLabelsById(current, legacy))
      : merged;
  await clearLegacyLocalLabels();
  return saved;
}

async function loadLabelsFromVault(): Promise<LabelDef[]> {
  if (!isVaultLoaded()) {
    try {
      await ensureVaultLoaded();
    } catch {
      // Vault unlock is optional for listing mail — label names may be missing until the user opens an encrypted message or creates a label.
      return [];
    }
  }

  const vaultLabels = getVaultLabels();
  return migrateLegacyLabelsIntoVault(vaultLabels);
}

type UseLabelsOptions = {
  runtime?: MailRuntime | null;
  /** When false, skips vault access (e.g. mailbox not provisioned yet). */
  enabled?: boolean;
};

/** Label definitions plus CRUD helpers; definitions live in the encrypted vault, assignments in JMAP keywords. */
export function useLabels(options: UseLabelsOptions = {}) {
  const { runtime = null, enabled = true } = options;
  const queryClient = useQueryClient();
  const canLoad = enabled && Boolean(runtime);

  const query = useQuery({
    queryKey: QUERY_KEYS.mailLabels(),
    queryFn: () => {
      if (!runtime) {
        throw new Error("Mail is not ready yet.");
      }
      return loadLabelsFromVault();
    },
    enabled: canLoad,
    staleTime: Infinity,
    retry: false,
  });

  const labels = query.data ?? NO_LABELS;

  const persistLabels = async (change: (current: LabelDef[]) => LabelDef[]) => {
    if (!runtime) {
      throw new Error("Mail is not ready yet.");
    }
    await ensureVaultLoaded();
    queryClient.setQueryData(QUERY_KEYS.mailLabels(), await saveVaultLabels(change));
  };

  const createLabel = async (name: string, color: string): Promise<LabelDef> => {
    const newLabel: LabelDef = {
      id: ExpoCrypto.randomUUID(),
      name,
      color,
    };
    await persistLabels((current) => [...current, newLabel]);
    return newLabel;
  };

  const deleteLabel = async (labelId: string): Promise<void> => {
    await persistLabels((current) => current.filter((l) => l.id !== labelId));
  };

  const refreshLabels = () => {
    if (canLoad) {
      // A failed refresh leaves the previously loaded labels in place.
      void query.refetch().catch(() => undefined);
    }
  };

  return {
    labels,
    loaded: query.isSuccess,
    createLabel,
    deleteLabel,
    refreshLabels,
  };
}
