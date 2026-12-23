import type { Schema } from "@workspace/api-contracts";
import * as z from "@workspace/calendar-core/zod";
import { parseEncryptedJsonPayload } from "@workspace/e2ee";
import type { ApiResponse } from "./http-client";

/** Where a device keeps the board's ideas between launches, sealed exactly as the server sent them. */
export type SealedListStore = {
  /** Every kept idea as read back; each is checked before it is used. */
  read(): Promise<unknown[]>;
  /** Saves `changed` and forgets every kept idea missing from `ids`. */
  keep(ids: readonly string[], changed: readonly Schema<"ListItem">[]): Promise<void>;
};

const keptListItemSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{1,64}$/),
  shareId: z.string().min(1).max(64).nullable(),
  encryptedContent: z.string().min(1),
  encryptionKeyVersion: z.number().int().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

/** An own idea still sealed with an earlier account key, which a kept copy must not go on needing. */
function needsRetiredKey(shareId: string | null, encryptedContent: string): boolean {
  return shareId === null && parseEncryptedJsonPayload(encryptedContent)?.version === 1;
}

/** Kept ideas by id; one that cannot be read or needs an earlier key is simply downloaded again. */
export async function readKeptListItems(store: SealedListStore): Promise<Map<string, ApiResponse<"ListItem">>> {
  const rows = await store.read().catch(() => []);
  return new Map(
    rows.flatMap((row) => {
      const kept = keptListItemSchema.safeParse(row);
      if (!kept.success) return [];
      const { id, shareId, encryptedContent, encryptionKeyVersion, createdAt, updatedAt } = kept.data;
      if (needsRetiredKey(shareId, encryptedContent)) return [];
      const item: ApiResponse<"ListItem"> = {
        id,
        shareId,
        encryptedContent,
        encryptionKeyVersion,
        createdAt: new Date(createdAt),
        updatedAt: new Date(updatedAt),
      };
      return [[id, item] as const];
    }),
  );
}

/** An idea as the API wrote it, so its `updatedAt` matches what the server compares at the next sync. */
export function sealedListItem(item: ApiResponse<"ListItem">): Schema<"ListItem"> {
  return {
    id: item.id,
    shareId: item.shareId ?? null,
    encryptedContent: item.encryptedContent,
    encryptionKeyVersion: item.encryptionKeyVersion,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}
