import type { JmapSession, MailStartUse } from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";
import type { JmapMailClient } from "./jmap-mail-client";
import type { KeyUseCount, MailKeyUseCount } from "./mail-key-use";

/** Totals only: nothing here names a message, folder or event. */
export type OlderKeyUse = {
  messages: MailKeyUseCount;
  folders: KeyUseCount;
  saved: KeyUseCount;
};

/** Checks, on this device and without changing anything, what a retired key is still needed for. */
export async function checkOlderKeyUse(input: {
  client: Pick<JmapMailClient, "countMailboxNameKeyUse" | "countMessageKeyUse">;
  session: JmapSession;
  api: Pick<CalendarApiService, "countAccountKeyUse">;
  readUse: (starts: Uint8Array[]) => Promise<MailStartUse[]>;
  signal: AbortSignal;
  onProgress?: (messagesRead: number) => void;
}): Promise<OlderKeyUse> {
  const { client, session, api, readUse, signal, onProgress } = input;
  const names = await client.countMailboxNameKeyUse(session);
  signal.throwIfAborted();
  return {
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

export function olderKeyUseText(use: OlderKeyUse): string {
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
