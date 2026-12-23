import type { JmapSession, MailStartUse } from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";
import type { JmapMailClient } from "./jmap-mail-client";
import type { MailApiService } from "./mail-api-service";
import type { KeyUseCount, MailKeyUseCount } from "./mail-key-use";

/** Totals only: nothing here names a message, folder or event. */
export type OlderKeyUse = {
  messages: MailKeyUseCount;
  folders: KeyUseCount;
  saved: KeyUseCount;
};

/** Checks, on this device and without changing anything, what a retired key is still needed for; null when another device replaced the mail key this one still calls current. */
export async function checkOlderKeyUse(input: {
  client: Pick<JmapMailClient, "countMailboxNameKeyUse" | "countMessageKeyUse">;
  session: JmapSession;
  api: Pick<CalendarApiService, "countAccountKeyUse">;
  mail: Pick<MailApiService, "getAccountStatus">;
  /** The fingerprint of the mail key this device unlocked. */
  unlockedKey: () => string | undefined | Promise<string>;
  readUse: (starts: Uint8Array[]) => Promise<MailStartUse[]>;
  signal: AbortSignal;
  onProgress?: (messagesRead: number) => void;
}): Promise<OlderKeyUse | null> {
  const { client, session, api, mail, unlockedKey, readUse, signal, onProgress } =
    input;
  const holdsLatestKey = async () => {
    signal.throwIfAborted();
    const { fingerprint } = await mail.getAccountStatus();
    signal.throwIfAborted();
    return fingerprint?.toUpperCase() === (await unlockedKey())?.toUpperCase();
  };
  if (!(await holdsLatestKey())) return null;
  const names = await client.countMailboxNameKeyUse(session);
  signal.throwIfAborted();
  const use = {
    folders: {
      total:
        names.current + names.historical + names.plaintext + names.unreadable,
      older: names.historical,
      unknown: names.unreadable,
    },
    saved: await api.countAccountKeyUse(signal),
    messages: await client.countMessageKeyUse(session, {
      readUse,
      signal,
      onProgress: ({ total }) => onProgress?.(total),
    }),
  };
  return (await holdsLatestKey()) ? use : null;
}

function listed(use: OlderKeyUse, field: keyof KeyUseCount): string {
  const parts: [number, string, string][] = [
    [use.messages[field], "message", "messages"],
    [use.folders[field], "folder name", "folder names"],
    [use.saved[field], "other item", "other items"],
  ];
  return parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
    .join(", ");
}

export function olderKeyUseText(use: OlderKeyUse | null): string {
  if (!use)
    return "Your mail key changed on another device. Close Mail and open it again, then check.";
  const older = listed(use, "older");
  const unknown = listed(use, "unknown");
  return [
    older
      ? `Still need an earlier key: ${older}.`
      : "Nothing was found that needs an earlier key.",
    unknown && `Could not be checked: ${unknown}.`,
    `Checked ${listed(use, "total") || "an empty mailbox"}.`,
    !use.messages.complete &&
      "Your mail kept changing during the check, so run it again.",
  ]
    .filter(Boolean)
    .join(" ");
}
