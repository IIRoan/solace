import { useState } from "react";
import { skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  indexedMailFiles,
  isOnConnectionCard,
  mailKeys,
  mayHoldMailFile,
  messageHasVisibleAttachments,
  runTasksWithConcurrencyLimit,
  type KnownMailFiles,
  type TitleIndexDocument,
} from "@workspace/calendar-core";

const NONE: KnownMailFiles = new Map();
const FILE_SEARCH_STEP = 100;

type ListedMail = Parameters<typeof mayHoldMailFile>[0];

/** Remembers in memory, by id alone, whether mail this device read holds a file. */
export function noteMailFiles(queryClient: QueryClient, files: KnownMailFiles): void {
  queryClient.setQueryData<KnownMailFiles>(mailKeys.files(), (known = NONE) =>
    [...files].every(([id, hasFile]) => known.has(id) && known.get(id) === hasFile) ? known : new Map([...known, ...files]),
  );
}

/** Which encrypted messages hold a file as far as this device has read them, which nothing the server lists can tell. */
export function useKnownMailFiles(): KnownMailFiles {
  const { data } = useQuery<KnownMailFiles>({
    queryKey: mailKeys.files(),
    queryFn: skipToken,
    gcTime: Infinity,
    staleTime: Infinity,
  });
  return data ?? NONE;
}

/** Learns which encrypted mail of a list holds a file: from the search index, and by reading a few at a time what it does not cover. */
export function useListedMailFiles<Message extends ListedMail>(input: {
  messages: readonly Message[];
  enabled: boolean;
  readIndex: () => Promise<readonly TitleIndexDocument[]>;
  readFile: (message: Message) => Promise<boolean>;
}): { files: KnownMailFiles; isReading: boolean } {
  const queryClient = useQueryClient();
  const files = useKnownMailFiles();
  const sealed = input.enabled
    ? input.messages.filter((message) => mayHoldMailFile(message) && !messageHasVisibleAttachments(message))
    : [];
  const { isFetching } = useQuery({
    queryKey: mailKeys.listedFiles(sealed.map((message) => message.id)),
    enabled: sealed.length > 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      const isKnown = ({ id }: Message) => queryClient.getQueryData<KnownMailFiles>(mailKeys.files())?.has(id) ?? false;
      if (!sealed.every(isKnown)) noteMailFiles(queryClient, indexedMailFiles(await input.readIndex().catch(() => [])));
      await runTasksWithConcurrencyLimit(
        sealed.map((message) => async () => {
          if (signal.aborted || isKnown(message)) return;
          const hasFile = await input.readFile(message).catch(() => undefined);
          // Mail that does not open is not tried again with every page, unless the server was away.
          if (hasFile !== undefined || !isOnConnectionCard("mail")) noteMailFiles(queryClient, new Map([[message.id, hasFile]]));
        }),
        2,
      );
      return null;
    },
  });
  return { files, isReading: isFetching };
}

/** Stops an attachment filter from paging through a whole mailbox by itself: it goes on while it finds files, which mail that did not open is not, or the user asks. */
export function useMailFileSearch(input: { enabled: boolean; scope: string; listed: number; found: number; isReading: boolean }) {
  const { enabled, scope, listed, found } = input;
  const [asked, setAsked] = useState({ scope, upTo: FILE_SEARCH_STEP });
  const upTo = asked.scope === scope ? asked.upTo : FILE_SEARCH_STEP;
  return {
    listed,
    isReading: enabled && input.isReading,
    isPaused: enabled && !input.isReading && listed >= upTo + found * 10,
    searchOlder: () => setAsked({ scope, upTo: listed + FILE_SEARCH_STEP }),
  };
}

export const MAIL_FILE_SEARCH_OLDER = "Search older mail";

export function mailFileSearchText(listed: number): string {
  return `Looked for attachments in the newest ${listed} messages.`;
}

export type MailFileSearch = ReturnType<typeof useMailFileSearch>;
