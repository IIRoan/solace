"use client";

import {
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  collectMailboxRestores,
  describeMailRestore,
  mailErrorMessage,
  mailFoldersKey,
  type MailMailboxRestore,
} from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { toast } from "@workspace/ui/lib/toast";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import { getPrimaryMailAccountId } from "@/lib/mail/jmap-client";
import type { ActiveMailboxState } from "@/lib/mail/mail-app-helpers";
import { restoreMailboxMessage } from "@/lib/mail/mail-list-merge";
import { readMailListSettings } from "@/lib/mail/mail-list-settings";
import {
  findCachedMailMessage,
  mergeMessageIntoMailboxCaches,
} from "@/lib/mail/mail-message-query";
import { mailQueryKeys, type MailMailboxMessagesCache } from "@/lib/mail/mail-query-keys";
import type { JmapEmailMessage } from "@/lib/mail/types";

const log = createLogger("mail-moves");

type MailFolders = Record<string, boolean>;

type MovedMessage = {
  /** Where this client shows the message. */
  folders: MailFolders;
  /** Where the server last said it is, which differs only while a step for it is under way. */
  confirmed: MailFolders;
  /** The newest read that said so, because an older one can answer later. */
  read: number;
  /** The last move, Undo or delete of it, which decides where it is shown. */
  step: number;
  /** Settles, never rejects, once that step is done, its check after a failure included; null from then on. */
  settled: Promise<unknown> | null;
};

type AccountMoves = {
  accountId: string;
  userId: string;
  messages: Map<string, MovedMessage>;
  lastStep: number;
  lastRead: number;
  /** Per folder being emptied: `listed` settles once it is certain what goes, which later steps for that folder wait for. */
  emptying: Map<string, { listed: Promise<unknown>; done: Promise<unknown> }>;
  /** Mail being deleted for good, so a second press does not report on it again. */
  deleting: Set<string>;
  writing: number;
  /** Mail that a pushed snapshot or a lost connection left in doubt, until the server has said where it is. */
  disputed: Set<string>;
};

type StepAnswer = {
  /** Where the server has a message now, or undefined when it did not say. */
  foldersNow: (messageId: string) => MailFolders | undefined;
  error?: unknown;
};

const READ_WAIT_MS = 5_000;
const noop = () => undefined;

const underWay = (state: AccountMoves) => [
  ...Array.from(state.emptying.values(), ({ done }) => done),
  ...Array.from(state.messages.values(), ({ settled }) => settled),
];

/** Waits for writes, but not for one that hangs, which must not keep a folder from opening. */
const settledOrSlow = (writes: (Promise<unknown> | null)[]) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, READ_WAIT_MS);
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    Promise.all(writes).then(finish, finish);
  });

export type MailMoveTarget = { id: string; done: string; failed: string };

function describeNotMoved(stayed: number, gone: number, isWhole: boolean): string {
  const one = isWhole && stayed + gone === 1 ? "The" : "1";
  return [
    stayed > 1 && `${stayed} messages are back where they were.`,
    stayed === 1 && `${one} message is back where it was.`,
    gone > 1 && `${gone} messages were deleted in the meantime.`,
    gone === 1 && `${one} message was deleted in the meantime.`,
  ].filter(Boolean).join(" ");
}

/** Moves mail at once, keeps answers read before a move from undoing it, and offers Undo until the toast goes. */
export function useMailMoves(input: {
  /** The open mailbox as last loaded, which may still hold mail that was moved out of it. */
  loadedMailbox: ActiveMailboxState | null;
  /** The open mailbox as shown. */
  activeMailboxRef: RefObject<ActiveMailboxState | null>;
  setActiveMailbox: Dispatch<SetStateAction<ActiveMailboxState | null>>;
  setSelectedMessageId: Dispatch<SetStateAction<string | null>>;
}) {
  const {
    loadedMailbox,
    activeMailboxRef,
    setActiveMailbox,
    setSelectedMessageId,
  } = input;
  const queryClient = useQueryClient();
  const stateRef = useRef<AccountMoves | null>(null);
  const [moved, setMoved] = useState<{
    accountId: string;
    folders: ReadonlyMap<string, MailFolders>;
  } | null>(null);

  const accountId = loadedMailbox
    ? getPrimaryMailAccountId(loadedMailbox.session)
    : null;
  const movedFolders = moved?.accountId === accountId ? moved?.folders : undefined;

  /** False for mail that was moved out of this folder here, or deleted, however old the list that still holds it. */
  const isInMailbox = (messageId: string, mailboxId: string | null): boolean => {
    const folders = movedFolders?.get(messageId);
    if (!folders) return true;
    return mailboxId ? folders[mailboxId] === true : mailFoldersKey(folders) !== "";
  };

  const shownMessages = loadedMailbox?.messages.filter((message) =>
    isInMailbox(message.id, loadedMailbox.selectedMailboxId),
  );
  const activeMailbox =
    loadedMailbox && shownMessages && shownMessages.length < loadedMailbox.messages.length
      ? { ...loadedMailbox, messages: shownMessages }
      : loadedMailbox;

  /** The moves of the mailbox that is open now; another account or a sign-out starts from nothing, also after Mail was left. */
  const activeState = (): AccountMoves | null => {
    const mailbox = activeMailboxRef.current;
    const openAccountId = mailbox ? getPrimaryMailAccountId(mailbox.session) : null;
    const userId = getActiveE2eeSession()?.userId;
    if (!openAccountId || !userId) stateRef.current = null;
    else if (stateRef.current?.accountId !== openAccountId || stateRef.current.userId !== userId)
      stateRef.current = { accountId: openAccountId, userId, messages: new Map(), lastStep: 0, lastRead: 0, emptying: new Map(), deleting: new Set(), writing: 0, disputed: new Set() };
    return stateRef.current;
  };
  const isOpen = (state: AccountMoves) => activeState() === state;

  const track = (state: AccountMoves, message: JmapEmailMessage): MovedMessage => {
    const known = state.messages.get(message.id);
    if (known) return known;
    const openFolder = activeMailboxRef.current?.selectedMailboxId;
    const folders = message.mailboxIds ?? (openFolder ? { [openFolder]: true } : {});
    const tracked = { folders, confirmed: folders, read: 0, step: 0, settled: null };
    state.messages.set(message.id, tracked);
    return tracked;
  };

  /** Shows mail in the folders it is in now, and closes the reader on mail that left the open one. */
  const place = (
    state: AccountMoves,
    messages: JmapEmailMessage[],
    foldersNow: (messageId: string) => MailFolders,
  ) => {
    const mailboxId = activeMailboxRef.current?.selectedMailboxId ?? "";
    const openIds = new Set(activeMailboxRef.current?.messages.map(({ id }) => id));
    const left = new Set<string>();
    const returned: JmapEmailMessage[] = [];
    // A page read during a slow Undo can have dropped mail that is shown here already.
    const isDropped = (id: string) => foldersNow(id)[mailboxId] === true && !openIds.has(id);
    const changed = messages.filter(
      (message) =>
        isDropped(message.id) || mailFoldersKey(track(state, message).folders) !== mailFoldersKey(foldersNow(message.id)),
    );
    if (changed.length === 0) return;
    for (const message of changed) {
      const known = track(state, message);
      const before = known.folders;
      const folders = foldersNow(message.id);
      known.folders = folders;
      const placed = { ...message, mailboxIds: folders };
      mergeMessageIntoMailboxCaches(queryClient, placed);
      if (before[mailboxId] && !folders[mailboxId]) left.add(message.id);
      if (folders[mailboxId] && (!before[mailboxId] || isDropped(message.id))) returned.push(placed);
    }
    setMoved({
      accountId: state.accountId,
      folders: new Map(Array.from(state.messages, ([id, { folders }]) => [id, folders])),
    });
    setSelectedMessageId((current) => (current && left.has(current) ? null : current));
    setActiveMailbox((current) =>
      current?.selectedMailboxId === mailboxId
        ? { ...current, messages: returned.reduce(restoreMailboxMessage, current.messages) }
        : current,
    );
  };

  /** Reads mail while no move is under way, or leaves out what a slow one decides, so the answer says where it is now, also when another device moved it; null once the mailbox closed or nobody wants the answer any more. */
  const readSettled = async <T extends { messages: JmapEmailMessage[] }>(
    read: () => Promise<T>,
    isWanted: () => boolean = () => true,
  ): Promise<T | null> => {
    const state = activeState();
    while (state && isOpen(state)) {
      await settledOrSlow(underWay(state));
      if (!isOpen(state)) break;
      // Taken after the wait, because each write that finishes counts as a step too.
      const step = state.lastStep;
      const undecided = new Set(Array.from(state.messages).flatMap(([id, { settled }]) => (settled ? id : [])));
      const order = ++state.lastRead;
      const page = await read();
      if (!isOpen(state) || !isWanted()) break;
      if (state.lastStep !== step) continue;
      const readFolders = new Map(page.messages.map(({ id, mailboxIds }) => [id, mailboxIds]));
      const known = page.messages.filter(({ id, mailboxIds }) => {
        const entry = state.messages.get(id);
        return mailboxIds && entry && entry.read < order && !undecided.has(id);
      });
      for (const message of known) Object.assign(track(state, message), { confirmed: message.mailboxIds, read: order });
      place(state, known, (id) => readFolders.get(id) ?? {});
      return page;
    }
    return null;
  };

  /** The records of a pushed snapshot that agree with the moves made here; the others may be older, so they are read again. */
  const trustedRecords = (snapshotAccountId: string, records: JmapEmailMessage[]): JmapEmailMessage[] => {
    const state = activeState();
    if (!state || state.accountId !== snapshotAccountId) return records;
    const agrees = (record: JmapEmailMessage) => {
      const known = state.messages.get(record.id);
      return !known || !record.mailboxIds || mailFoldersKey(known.folders) === mailFoldersKey(record.mailboxIds);
    };
    for (const record of records) if (!agrees(record)) state.disputed.add(record.id);
    if (state.disputed.size === 0) return records;
    const disputed = [...state.disputed];
    const confirm = async () => {
      const answer = await readSettled(async () => {
        const mailbox = activeMailboxRef.current;
        if (!mailbox) throw new Error("Your mailbox is not connected.");
        const found = await mailbox.client.getMessagesByIds(mailbox.session, disputed, { includeBodies: false });
        const gone = disputed.filter((id) => !found.some((message) => message.id === id));
        return { messages: [...found, ...findMessages(gone).map((message) => ({ ...message, mailboxIds: {} }))] };
      });
      if (answer) for (const id of disputed) if (!state.messages.get(id)?.settled) state.disputed.delete(id);
    };
    void confirm().catch((error: unknown) => log.warn("Could not confirm where moved mail is", error));
    return records.filter(agrees);
  };

  const findMessages = (messageIds: string[]): JmapEmailMessage[] => {
    const listed = activeMailboxRef.current?.messages ?? [];
    const searches = queryClient.getQueriesData<{ messages: JmapEmailMessage[] }>({
      queryKey: mailQueryKeys.inlineSearches(),
    });
    const threads = queryClient.getQueriesData<JmapEmailMessage[]>({ queryKey: mailQueryKeys.threads() });
    const others = [
      ...searches.flatMap(([, result]) => result?.messages ?? []),
      ...threads.flatMap(([, messages]) => messages ?? []),
    ];
    return messageIds.flatMap(
      (id) =>
        listed.find((message) => message.id === id) ??
        findCachedMailMessage(queryClient, id) ??
        others.find((message) => message.id === id) ??
        [],
    );
  };

  /** The folders a message is in as far as this client knows. */
  const foldersOf = (messageId: string): MailFolders | undefined =>
    stateRef.current?.messages.get(messageId)?.folders ?? findMessages([messageId])[0]?.mailboxIds;

  /** The same mail as this client has it now, so a read, star or label change made meanwhile is kept. */
  const latest = (messages: JmapEmailMessage[]) => {
    const found = new Map(findMessages(messages.map(({ id }) => id)).map((message) => [message.id, message]));
    return messages.map((message) => found.get(message.id) ?? message);
  };

  /** Where the server has this mail, or null once the mailbox closed. */
  const readFolders = async (state: AccountMoves, ids: string[]) => {
    const mailbox = activeMailboxRef.current;
    if (!mailbox || !isOpen(state)) return null;
    const found = await mailbox.client.getMessagesByIds(mailbox.session, ids, { includeBodies: false });
    const folders = new Map(found.map(({ id, mailboxIds }) => [id, mailboxIds]));
    return (id: string): MailFolders => folders.get(id) ?? {};
  };

  /** Writes one step once the earlier ones are done, then shows its mail where the server has it, unless a later step decides that. */
  const writeStep = (
    state: AccountMoves,
    step: number,
    earlier: Promise<unknown>,
    affected: () => JmapEmailMessage[],
    write: () => Promise<StepAnswer>,
  ) => {
    const run = async () => {
      await earlier;
      if (!isOpen(state)) return null;
      const { foldersNow, error } = await write().catch((failure: unknown): StepAnswer => ({ foldersNow: noop, error: failure }));
      const messages = affected();
      const inDoubt = messages.flatMap(({ id }) => (foldersNow(id) ? [] : id));
      // An answer can get lost once the work is done, so the server says where the mail without one is.
      const found = inDoubt.length > 0 ? await readFolders(state, inDoubt).catch(() => null) : null;
      if (!isOpen(state)) return null;
      for (const message of messages) {
        const folders = foldersNow(message.id) ?? found?.(message.id);
        if (folders) track(state, message).confirmed = folders;
        else state.disputed.add(message.id);
      }
      const decided = latest(messages).filter((message) => track(state, message).step <= step);
      place(state, decided, (id) => state.messages.get(id)?.confirmed ?? {});
      return { error, isConfirmed: inDoubt.length === 0 || found !== null, decided };
    };
    state.writing += 1;
    return run().finally(() => {
      state.writing -= 1;
      // A page that is being read meanwhile may be from before this write.
      state.lastStep += 1;
      void queryClient.invalidateQueries({ queryKey: mailQueryKeys.inlineSearches() });
    });
  };

  /** Runs one move, Undo or delete, which shows at once and is written after earlier steps for the same mail. */
  const runStep = (
    state: AccountMoves,
    messages: JmapEmailMessage[],
    shownIn: (messageId: string) => MailFolders,
    write: () => Promise<StepAnswer>,
  ) => {
    const step = ++state.lastStep;
    const tracked = messages.map((message) => track(state, message));
    // Mail this client does not know could be in any folder.
    const touches = (folder: string) =>
      messages.length === 0 ||
      tracked.some(({ folders, confirmed }) => folders[folder] || confirmed[folder]) ||
      messages.some(({ id }) => shownIn(id)[folder]);
    const listings = Array.from(state.emptying).flatMap(([folder, { listed }]) => (touches(folder) ? listed : []));
    const earlier = Promise.all([...listings, ...tracked.map(({ settled }) => settled)]);
    const done = writeStep(state, step, earlier, () => messages, write);
    const settled = done.then(noop, noop).then(() => {
      for (const entry of tracked) if (entry.settled === settled) entry.settled = null;
    });
    for (const entry of tracked) Object.assign(entry, { step, settled });
    place(state, latest(messages), shownIn);
    return done;
  };

  /** Takes mail out of the open folder at once; a move the server refuses puts it back and says so. */
  const move = (messageIds: string[], target: MailMoveTarget) => {
    const mailbox = activeMailboxRef.current;
    const state = activeState();
    if (!mailbox || !state || messageIds.length === 0) return;
    const { client, session } = mailbox;
    const messages = findMessages(messageIds);
    const id = `mail-move-${state.lastStep + 1}`;
    const isIn = (messageId: string, folders: MailFolders | undefined) =>
      mailFoldersKey(state.messages.get(messageId)?.folders) === mailFoldersKey(folders);
    const targetFolders = { [target.id]: true };
    const originals = new Map(messages.map((message) => [message.id, track(state, message).folders]));
    const answered = new Set<string>();
    const moving = runStep(state, messages, () => targetFolders, async () => {
      // An earlier move of this mail may have failed since, and another device may have moved it.
      for (const message of messages) originals.set(message.id, track(state, message).confirmed);
      const { origins, moved, refused, error } = await client.moveMessages(session, messageIds, target.id);
      const foldersNow = new Map<string, MailFolders>(moved.map((messageId) => [messageId, targetFolders]));
      // Refused mail that the same request did not find is gone.
      for (const messageId of refused) foldersNow.set(messageId, {});
      for (const { id: messageId, mailboxIds } of origins) {
        answered.add(messageId);
        if (mailFoldersKey(mailboxIds) !== mailFoldersKey(targetFolders)) originals.set(messageId, mailboxIds);
        if (refused.includes(messageId)) foldersNow.set(messageId, mailboxIds);
      }
      return { foldersNow: (messageId) => foldersNow.get(messageId), error };
    });

    let refused: JmapEmailMessage[] = [];
    let isUndone = false;
    const undo = async () => {
      if (isUndone || !isOpen(state)) return;
      isUndone = true;
      const moved = messages.filter((message) => !refused.some(({ id: messageId }) => messageId === message.id));
      // Mail that is on its way elsewhere stays shown there; the server says whether it got there.
      const shownIn = (messageId: string) =>
        (isIn(messageId, targetFolders) ? originals.get(messageId) : state.messages.get(messageId)?.folders) ?? {};
      const result = await runStep(state, moved, shownIn, async () => {
        const restores = moved.flatMap(({ id: messageId }) =>
          answered.has(messageId) ? { id: messageId, mailboxIds: originals.get(messageId) } : [],
        );
        // Without the answer to the move nobody knows for certain where the mail was.
        if (restores.length === 0 && moved.length > 0) throw new Error("Could not undo the move.");
        const elsewhere = await client.restoreMessageMailboxes(session, collectMailboxRestores(restores), target.id);
        const foldersNow = new Map(elsewhere.map((restore) => [restore.id, restore.mailboxIds]));
        return {
          foldersNow: (messageId) =>
            foldersNow.get(messageId) ??
            (answered.has(messageId) ? originals.get(messageId) : state.messages.get(messageId)?.confirmed) ??
            {},
        };
      });
      if (!result) return;
      const restored = moved.filter((message) => isIn(message.id, originals.get(message.id))).length;
      if (result.error) log.error("Failed to undo a move", result.error);
      if (result.error && !(result.isConfirmed && restored === moved.length))
        toast.error(mailErrorMessage(result.error, "Could not undo the move."));
      else toast(describeMailRestore(restored, moved.length));
    };

    toast(target.done, {
      id,
      ...(messages.length > 0 && {
        duration: readMailListSettings().undoToastDurationMs,
        action: {
          label: "Undo",
          onClick: () => void undo().catch((error: unknown) => log.error("Undo did not finish", error)),
        },
      }),
    });
    const reportFailure = async () => {
      const result = await moving;
      if (!result?.error) return;
      log.error("Failed to move mail", result.error);
      refused = result.decided.filter((message) => !isIn(message.id, targetFolders));
      if (refused.length === 0 && messages.length > 0) return;
      const stayed = refused.filter((message) => !isIn(message.id, {}));
      const [first] = stayed;
      const whole = refused.length === messages.length;
      toast.error(mailErrorMessage(result.error, target.failed), {
        // The mail that did move keeps its toast, and with it Undo.
        id: whole ? id : undefined,
        action: first && refused.length === 1 ? { label: "Open", onClick: () => setSelectedMessageId(first.id) } : undefined,
        description:
          refused.length > 0 && result.isConfirmed
            ? describeNotMoved(stayed.length, refused.length - stayed.length, whole)
            : undefined,
      });
    };
    void reportFailure().catch((error: unknown) => log.error("A move did not finish", error));
  };

  /** Deletes mail in this folder for good; `send` returns what the server had elsewhere. An Undo pressed meanwhile waits and finds the mail gone. */
  const destroy = async (
    messageIds: string[],
    mailboxId: string,
    send: (idsInMailbox: string[]) => Promise<MailMailboxRestore[]>,
    /** Runs before the mail goes, so the reader can still move on to the next message. */
    onDeleted: (deletedIds: string[]) => void,
  ) => {
    const state = activeState();
    if (!state) return;
    const messages = findMessages(messageIds.filter((id) => !state.deleting.has(id)));
    if (messages.length === 0) return;
    for (const { id } of messages) state.deleting.add(id);
    const deleting = runStep(state, messages, (id) => state.messages.get(id)?.folders ?? {}, async () => {
      const inMailbox = messages.flatMap((message) => (track(state, message).confirmed[mailboxId] ? message.id : []));
      const left = await send(inMailbox).catch(async (error: unknown) => {
        const folders = await readFolders(state, inMailbox).catch(() => null);
        if (!folders || inMailbox.some((id) => folders(id)[mailboxId])) throw error;
        // Only the answer got lost: what is nowhere any more was deleted.
        return inMailbox.filter((id) => mailFoldersKey(folders(id)) !== "").map((id) => ({ id, mailboxIds: folders(id) }));
      });
      const elsewhere = new Map(left.map(({ id, mailboxIds }) => [id, mailboxIds]));
      if (isOpen(state)) onDeleted(inMailbox.filter((id) => !elsewhere.has(id)));
      return {
        foldersNow: (id) => elsewhere.get(id) ?? (inMailbox.includes(id) ? {} : (state.messages.get(id)?.confirmed ?? {})),
      };
    });
    const result = await deleting.finally(() => {
      for (const { id } of messages) state.deleting.delete(id);
    });
    if (result?.error) throw result.error;
  };

  /** Deletes what is in a folder for good once the steps under way are done; mail moved there after that is not taken along. */
  const empty = async (mailboxId: string): Promise<number | null> => {
    const mailbox = activeMailboxRef.current;
    const state = activeState();
    if (!mailbox || !state) return null;
    const inFolder = () => {
      const open = activeMailboxRef.current;
      const shown = open?.selectedMailboxId === mailboxId ? open.messages : [];
      const held = queryClient.getQueryData<MailMailboxMessagesCache>(mailQueryKeys.mailboxMessages(mailboxId))?.messages ?? [];
      const ids = new Set([...state.messages.keys(), ...[...shown, ...held].map(({ id }) => id)]);
      return findMessages([...ids]).filter((message) => track(state, message).confirmed[mailboxId]);
    };
    const elsewhere = Array.from(state.messages).flatMap(([id, { folders }]) => (folders[mailboxId] ? [] : id));
    let deleted = 0;
    let onListed: () => void = noop;
    const listing = new Promise<void>((resolve) => { onListed = resolve; });
    const emptying = writeStep(state, ++state.lastStep, Promise.all(underWay(state)), inFolder, async () => {
      // Mail whose move or Undo was never answered may be here after all.
      const inDoubt = elsewhere.filter((id) => state.disputed.has(id));
      const folders = inDoubt.length > 0 ? await readFolders(state, inDoubt) : null;
      const isStillIn = (id: string) =>
        (folders && state.disputed.has(id) ? folders(id) : state.messages.get(id)?.confirmed)?.[mailboxId] === true;
      if (elsewhere.some(isStillIn))
        throw new Error("Some mail could not be moved out of this folder, so nothing was deleted.");
      const { deletedIds, left } = await mailbox.client.emptyMailbox(mailbox.session, mailboxId, onListed);
      deleted = deletedIds.length;
      const foldersNow = new Map<string, MailFolders>(left.map((message) => [message.id, message.mailboxIds]));
      for (const id of deletedIds) foldersNow.set(id, {});
      // Mail shown here that the server no longer listed was moved or deleted elsewhere, and is looked up.
      return { foldersNow: (id) => foldersNow.get(id) };
    });
    const done = emptying.then(noop, noop);
    state.emptying.set(mailboxId, { listed: Promise.race([listing, done]), done });
    const result = await emptying;
    if (!result) return null;
    if (result.error) throw result.error;
    return deleted;
  };

  return {
    activeMailbox,
    isInMailbox,
    foldersOf,
    move,
    destroy,
    empty,
    readSettled,
    trustedRecords,
    isMoving: () => (stateRef.current?.writing ?? 0) > 0,
    reset: () => {
      stateRef.current = null;
      setMoved(null);
    },
  };
}
