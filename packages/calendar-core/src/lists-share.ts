import type { Schema } from "@workspace/api-contracts";
import { AES_GCM_KEY_BYTES } from "./crypto-policy";
import type { ListIdea } from "./lists";
import { listSectionsSchema, type ListSection } from "./lists-sections";
import { base64UrlToBytes, bytesToBase64Url } from "./search-index-crypto";
import * as z from "./zod";

export type ListShareMember = Schema<"ListShareMember">;

/** The shared list this account belongs to; `key` is null when this device cannot open it, `sections` until a member saved some, `inviteLink` while this account's invite is still open. */
export type ListShareView = {
  id: string;
  ended: boolean;
  members: ListShareMember[];
  key: Uint8Array | null;
  sections: ListSection[] | null;
  encryptedSettings: string | null;
  inviteLink: string | null;
};

/** What writes into a shared list need: its id and its opened key. */
export type ListShareKey = { id: string; key: Uint8Array };

/** The board as loaded: every idea this account sees and the shared list holding some of them; `leftShare` when this load left an ended one and moved its sections into the account's settings. */
export type ListBoard = { ideas: ListIdea[]; share: ListShareView | null; leftShare?: true };

/** What a pasted invite turned out to be, once its secret opened the list key. */
export type ListShareInviteView = {
  id: string;
  shareId: string;
  key: Uint8Array;
  inviterName: string;
  inviterEmail: string;
  expiresAt: Date;
};

const INVITE_FRAGMENT = "join=";
const INVITE_CODE = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{16,128})$/;
const sealedKeySchema = z.object({ key: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/) }).strict();

/** Key bytes of the size the crypto policy sets for AES-GCM, or null. */
function keyBytes(encoded: string): Uint8Array | null {
  const bytes = base64UrlToBytes(encoded);
  return bytes.length === AES_GCM_KEY_BYTES ? bytes : null;
}

/** Binds a member's sealed copy of the list key to its shared list. */
export function listShareKeyAad(shareId: string): string {
  return `list-share-key:v1:${shareId}`;
}

/** Binds the invite's copy of the list key to the invite and its shared list. */
export function listShareInviteAad(shareId: string, inviteId: string): string {
  return `list-share-invite:v1:${shareId}:${inviteId}`;
}

/** Binds the shared list's sealed sections to it. */
export function listShareSettingsAad(shareId: string): string {
  return `list-share-settings:v1:${shareId}`;
}

const shareSettingsSchema = z.strictObject({ v: z.literal(1), sections: listSectionsSchema });

export function listShareSettingsPayload(sections: readonly ListSection[]) {
  return { v: 1 as const, sections: [...sections] };
}

export function parseListShareSettings(value: unknown): ListSection[] | null {
  const parsed = shareSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data.sections : null;
}

export function listKeyPayload(key: Uint8Array): { key: string } {
  return { key: bytesToBase64Url(key) };
}

export function parseListKeyPayload(value: unknown): Uint8Array | null {
  const parsed = sealedKeySchema.safeParse(value);
  return parsed.success ? keyBytes(parsed.data.key) : null;
}

/** The invite's secret sits in the fragment, which browsers never send to a server. */
export function listInviteLink(origin: string, inviteId: string, secret: Uint8Array): string {
  return `${origin}/lists#${INVITE_FRAGMENT}${inviteId}.${bytesToBase64Url(secret)}`;
}

/** The invite in a pasted link, fragment or bare code; null for anything else. */
export function parseListInvite(text: string): { inviteId: string; secret: Uint8Array } | null {
  const trimmed = text.trim();
  const fragment = trimmed.slice(trimmed.indexOf("#") + 1);
  const code = fragment.startsWith(INVITE_FRAGMENT) ? fragment.slice(INVITE_FRAGMENT.length) : fragment;
  const match = INVITE_CODE.exec(code);
  const secret = match?.[2] ? keyBytes(match[2]) : null;
  return match?.[1] && secret ? { inviteId: match[1], secret } : null;
}

/** The last invite link this account made, kept sealed in its settings so its other devices can show it again. */
export const listInviteLinkSchema = z
  .string()
  .max(512)
  .refine((link) => parseListInvite(link) !== null);

/** The other account on the shared list, once someone joined. */
export function listSharePartner(share: ListShareView | null): ListShareMember | null {
  return share?.members.find((member) => !member.you) ?? null;
}

/** The sharing line in Lists settings: who the board is shared with, that no one joined yet, or that it is not shared. */
export function listShareStatus(share: ListShareView | null): { title: string; detail: string } {
  const partner = listSharePartner(share);
  if (partner) {
    return {
      title: `Shared with ${partner.name || partner.email}`,
      detail: partner.name ? partner.email : "You both see and change the same ideas.",
    };
  }
  if (share) return { title: "No one has joined yet", detail: "A new link replaces the last one." };
  return { title: "Not shared", detail: "Invite one other account to this board." };
}

/** New ideas go to the shared list while it is open here, else to the account's own. */
export function listWriteShare(share: ListShareView | null): ListShareKey | null {
  return share && !share.ended && share.key ? { id: share.id, key: share.key } : null;
}
