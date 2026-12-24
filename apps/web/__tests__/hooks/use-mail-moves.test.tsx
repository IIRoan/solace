/** @jest-environment jsdom */

import React, { act, useEffect, useLayoutEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { resolveMailServerPolicy } from "@workspace/calendar-core";
import { createRoot, type Root } from "react-dom/client";

const mockToast = jest.fn();
const mockToastError = jest.fn();
jest.mock("@workspace/ui/lib/toast", () => ({
  toast: Object.assign((...args: unknown[]) => mockToast(...args), {
    error: (...args: unknown[]) => mockToastError(...args),
  }),
}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

let mockUserId: string | null = "opaque-user";
jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => (mockUserId ? { userId: mockUserId } : null),
}));

import { useMailMoves } from "@/hooks/use-mail-moves";
import { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type { ActiveMailboxState } from "@/lib/mail/mail-app-helpers";
import { mailQueryKeys, type MailMailboxMessagesCache } from "@/lib/mail/mail-query-keys";
import type { JmapEmailMessage } from "@/lib/mail/types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Folders = Record<string, boolean>;
type Call = [string, Record<string, unknown>, string];

/** What the fake mail server holds; requests read and change it when they are answered. */
let server: Map<string, Folders>;
/** The folder writes in the order the server took them. */
let writes: Record<string, Folders>[];
let refused: Set<string>;
let offline: boolean;
/** Every request the server got, with the account it was for. */
let asked: [string, unknown][];
/** Set to hold a request before the server sees it, or to lose its answer afterwards. */
let beforeCall: ((call: Call) => Promise<void> | void) | null;
let afterCall: ((call: Call) => void) | null;

const sessionFor = (accountId: string) => ({
  accounts: { [accountId]: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": accountId },
  apiUrl: "https://mail.solace.test/jmap/",
});

const row = (id: string, folders: Folders = server.get(id) ?? {}): JmapEmailMessage => ({
  id,
  threadId: `thread-${id}`,
  subject: `Subject ${id}`,
  receivedAt: `2026-12-01T10:00:0${9 - Number(id.at(-1))}.000Z`,
  keywords: {},
  mailboxIds: folders,
});

function answer(call: Call): unknown[] {
  const [name, args, id] = call;
  if (name === "Email/query") {
    const { inMailbox } = args.filter as { inMailbox: string };
    const ids = [...server].flatMap(([key, folders]) => (folders[inMailbox] ? key : []));
    return [name, { ids: ids.slice(Number(args.position ?? 0)), position: args.position ?? 0, total: ids.length }, id];
  }
  if (name === "Email/get") {
    const ids = args.ids as string[];
    return [name, { state: "s1", list: ids.filter((key) => server.has(key)).map((key) => row(key)), notFound: [] }, id];
  }
  if (args.destroy) {
    for (const key of args.destroy as string[]) server.delete(key);
    return [name, { destroyed: args.destroy }, id];
  }
  const update = args.update as Record<string, { mailboxIds: Folders }>;
  const notUpdated: Record<string, unknown> = {};
  const taken: Record<string, Folders> = {};
  for (const [key, { mailboxIds }] of Object.entries(update)) {
    if (refused.has(key)) notUpdated[key] = { type: "forbidden" };
    else if (!server.has(key)) notUpdated[key] = { type: "notFound" };
    else {
      server.set(key, mailboxIds);
      taken[key] = mailboxIds;
    }
  }
  writes.push(taken);
  const updated = Object.fromEntries(Object.keys(taken).map((key) => [key, null]));
  return [name, { updated, ...(Object.keys(notUpdated).length > 0 && { notUpdated }) }, id];
}

const client = new StalwartJmapClient({
  baseUrl: "https://mail.solace.test",
  accessToken: "synthetic-token",
  fetcher: async (_url, init) => {
    const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Call[] };
    const methodResponses: unknown[] = [];
    for (const call of methodCalls) {
      await beforeCall?.(call);
      asked.push([call[0], call[1].accountId]);
      if (offline) throw new TypeError("Failed to fetch");
      methodResponses.push(answer(call));
      afterCall?.(call);
    }
    return { ok: true, status: 200, json: async () => ({ methodResponses }) } as Response;
  },
});

const mailboxFor = (accountId: string, folder: string): ActiveMailboxState => ({
  session: sessionFor(accountId),
  client,
  messages: [...server].filter(([, folders]) => folders[folder]).map(([id]) => row(id)),
  mailboxes: [],
  identities: [],
  pickerIdentities: [],
  email: "owner@solace.test",
  selectedMailboxId: folder,
  hasMore: false,
  accountEncryptedAtRest: false,
  mailServerPolicy: resolveMailServerPolicy({}),
  storedVault: { vaultVersion: 1, encryptedVaultB64: "synthetic", kdf: "argon2id", kdfParams: { saltB64: "synthetic", memoryKiB: 8, iterations: 1, parallelism: 1 } },
  unlockedVault: {
    userId: "opaque-user",
    email: "owner@solace.test",
    publicKeyArmored: "synthetic",
    publicKeyFingerprint: "synthetic",
    encryptedPrivateKeyArmored: "synthetic",
    kdf: "argon2id",
    kdfParams: { saltB64: "synthetic", memoryKiB: 8, iterations: 1, parallelism: 1 },
  },
} as unknown as ActiveMailboxState); // Only the fields the moves read.

let view: {
  moves: ReturnType<typeof useMailMoves>;
  rows: string[];
  selected: string | null;
  open: (mailbox: ActiveMailboxState | null) => void;
  select: (id: string | null) => void;
};
let root: Root;
let queryClient: QueryClient;

function Probe({ initial }: { initial: ActiveMailboxState }) {
  const [loadedMailbox, setActiveMailbox] = useState<ActiveMailboxState | null>(initial);
  const [selected, setSelectedMessageId] = useState<string | null>(null);
  const activeMailboxRef = useRef<ActiveMailboxState | null>(null);
  const moves = useMailMoves({ loadedMailbox, activeMailboxRef, setActiveMailbox, setSelectedMessageId });
  const { activeMailbox } = moves;
  useLayoutEffect(() => {
    activeMailboxRef.current = activeMailbox;
  }, [activeMailbox]);
  useEffect(() => {
    view = {
      moves,
      rows: activeMailbox?.messages.map((message) => message.id) ?? [],
      selected,
      open: setActiveMailbox,
      select: setSelectedMessageId,
    };
  }, [moves, activeMailbox, selected]);
  return null;
}

/** Long enough for a write, the read that checks it and their updates; the fake server answers without a delay. */
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const toTrash = { id: "trash", done: "Moved to trash", failed: "Failed to move message to trash." };

const toWork = { id: "work", done: "Moved to Work", failed: "Failed to move the message." };
const onDeleted = jest.fn<(ids: string[]) => void>();
const deleteFrom = (mailboxId: string, ids: string[]) =>
  view.moves.destroy(ids, mailboxId, (found) => client.destroyMessagesIn(sessionFor("acc"), found, mailboxId), onDeleted);
/** A folder's list as held in memory. */
const hold = (folder: string, messages: JmapEmailMessage[], hasMore = false) =>
  queryClient.setQueryData<MailMailboxMessagesCache>(mailQueryKeys.mailboxMessages(folder), { messages, hasMore });
const heldIds = (folder: string) =>
  queryClient.getQueryData<MailMailboxMessagesCache>(mailQueryKeys.mailboxMessages(folder))?.messages.map(({ id }) => id);

/** Starts emptying Trash without waiting for it. */
async function startEmptying() {
  let done: Promise<number | null> = Promise.resolve(null);
  await act(async () => { done = view.moves.empty("trash"); });
  return { done };
}

async function move(ids: string[], target = toTrash) {
  await act(async () => { view.moves.move(ids, target); });
}

/** Presses Undo on the toast of the nth move. */
async function undo(nth = 0) {
  const toasts = mockToast.mock.calls.filter(([, options]) => (options as { action?: unknown } | undefined)?.action);
  const options = toasts[nth]?.[1] as { action: { label: string; onClick: () => void } };
  expect(options.action.label).toBe("Undo");
  await act(async () => { options.action.onClick(); });
}

const isWrite = ([name]: Call) => name === "Email/set";
const isDestroy = ([name, args]: Call) => name === "Email/set" && args.destroy !== undefined;

/** Holds the next folder write, or another request, until released. */
function holdNextWrite(isHeld: (call: Call) => boolean = isWrite) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  beforeCall = (call) => {
    if (!isHeld(call)) return undefined;
    beforeCall = null;
    return held;
  };
  return async () => {
    release();
    await flush();
  };
}

const said = () => mockToast.mock.calls.map(([text]) => text);

beforeEach(async () => {
  jest.clearAllMocks();
  server = new Map<string, Folders>([["m1", { inbox: true }], ["m2", { inbox: true, work: true }], ["m3", { inbox: true }]]);
  writes = [];
  asked = [];
  mockUserId = "opaque-user";
  refused = new Set();
  offline = false;
  beforeCall = null;
  afterCall = null;
  queryClient = new QueryClient();
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}><Probe initial={mailboxFor("acc", "inbox")} /></QueryClientProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
});

describe("moving mail", () => {
  it("takes the mail out of the list and closes its reader before the server answers", async () => {
    const release = holdNextWrite();
    await act(async () => view.select("m1"));
    await move(["m1"]);
    expect(view).toMatchObject({ rows: ["m2", "m3"], selected: null });
    expect(said()).toEqual(["Moved to trash"]);
    expect(writes).toEqual([]);
    expect(view.moves.isMoving()).toBe(true);

    await release();
    expect(writes).toEqual([{ m1: { trash: true } }]);
    expect(view.moves.isMoving()).toBe(false);
  });

  it("puts the mail back in all its folders on Undo, without opening it", async () => {
    await move(["m2"]);
    await flush();
    await undo();
    await flush();
    expect(server.get("m2")).toEqual({ inbox: true, work: true });
    expect(view).toMatchObject({ rows: ["m1", "m2", "m3"], selected: null });
    expect(said()).toEqual(["Moved to trash", "Message restored"]);
  });

  it("shows the mail again at once when Undo is pressed while the move is under way, and undoes it after", async () => {
    const release = holdNextWrite();
    await move(["m1"]);
    await undo();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(writes).toEqual([]);

    await release();
    await flush();
    expect(writes).toEqual([{ m1: { trash: true } }, { m1: { inbox: true } }]);
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(said()).toEqual(["Moved to trash", "Message restored"]);
  });

  it("puts refused mail back and says so", async () => {
    refused.add("m1");
    await move(["m1"]);
    await flush();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(mockToastError).toHaveBeenCalledWith("Failed to move message to trash.", expect.objectContaining({
      id: (mockToast.mock.calls[0]?.[1] as { id: string }).id,
      description: "The message is back where it was.",
    }));
  });

  it("puts the mail back when the connection is gone", async () => {
    offline = true;
    await move(["m1"]);
    await flush();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(mockToastError.mock.calls[0]?.[0]).toMatch(/connection/);
  });

  it("keeps mail moved when only the answer got lost", async () => {
    afterCall = ([name]) => {
      if (name === "Email/set") throw new TypeError("Failed to fetch");
    };
    await move(["m1"]);
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("puts back only what the server refused of several messages", async () => {
    refused.add("m3");
    await move(["m1", "m2", "m3"]);
    await flush();
    expect(view.rows).toEqual(["m3"]);
    // The first toast stays, because Undo still applies to the rest.
    expect(mockToastError).toHaveBeenCalledWith(
      "Failed to move message to trash.",
      expect.objectContaining({ id: undefined, description: "1 message is back where it was." }),
    );
    await undo();
    await flush();
    expect(server.get("m2")).toEqual({ inbox: true, work: true });
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(said().at(-1)).toBe("Restored 2 messages");
  });

  it("keeps Undo for the mail that moved when some was refused and the connection drops right after", async () => {
    refused.add("m3");
    afterCall = (call) => { if (isWrite(call)) offline = true; };
    await move(["m1", "m2", "m3"]);
    await flush();
    expect(view.rows).toEqual(["m3"]);
    expect(mockToastError).toHaveBeenCalledWith(
      "Failed to move message to trash.",
      expect.objectContaining({ id: undefined, description: "1 message is back where it was." }),
    );
    offline = false;
    afterCall = null;
    await undo();
    await flush();
    expect([server.get("m1"), server.get("m2")]).toEqual([{ inbox: true }, { inbox: true, work: true }]);
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(said().at(-1)).toBe("Restored 2 messages");
  });

  it("sends a second move of the same mail only after the first, and leaves it alone on the first one's Undo", async () => {
    const release = holdNextWrite();
    await move(["m1"]);
    await move(["m1"], toWork);
    await flush();
    expect(writes).toEqual([]);
    await release();
    await flush();
    expect(writes).toEqual([{ m1: { trash: true } }, { m1: { work: true } }]);

    await undo(0);
    await flush();
    expect(server.get("m1")).toEqual({ work: true });
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(said().at(-1)).toBe("This message was moved or deleted since, so there is nothing to undo.");

    await undo(1);
    await flush();
    expect(server.get("m1")).toEqual({ trash: true });
  });

  it("undoes the first of two moves once the second is undone", async () => {
    await move(["m1"]);
    await move(["m1"], toWork);
    await flush();
    await undo(1);
    await flush();
    await undo(0);
    await flush();
    expect(server.get("m1")).toEqual({ inbox: true });
    expect(said().slice(-2)).toEqual(["Message restored", "Message restored"]);
  });

  it("undoes a second move to where the mail really was when the first one was refused", async () => {
    const release = holdNextWrite();
    refused.add("m1");
    await move(["m1"]);
    await move(["m1"], toWork);
    afterCall = ([name]) => { if (name === "Email/set") refused.clear(); };
    await release();
    expect(server.get("m1")).toEqual({ work: true });
    expect(mockToastError).not.toHaveBeenCalled();
    await undo(1);
    await flush();
    expect(server.get("m1")).toEqual({ inbox: true });
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
  });

  it("shows the mail where it was before either of two moves that never reached the server", async () => {
    const release = holdNextWrite();
    await move(["m1"]);
    await move(["m1"], toWork);
    offline = true;
    await release();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  it("puts mail back where the server had it, not where an old list said it was", async () => {
    server.set("m1", { work: true });
    await move(["m1"]);
    await flush();
    await undo();
    await flush();
    expect(server.get("m1")).toEqual({ work: true });
    expect(view.rows).toEqual(["m2", "m3"]);
  });

  it("brings mail back into view on Undo when another device had already moved it to the same folder", async () => {
    server.set("m1", { trash: true });
    await move(["m1"]);
    await flush();
    await undo();
    await flush();
    expect(server.get("m1")).toEqual({ inbox: true });
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps a read mark that was set after the move", async () => {
    await move(["m1"]);
    await flush();
    const cached = queryClient.getQueryData<JmapEmailMessage>(mailQueryKeys.message("m1"));
    queryClient.setQueryData(mailQueryKeys.message("m1"), { ...cached, keywords: { $seen: true } });
    hold("inbox", [row("m2")]);
    await undo();
    await flush();
    const held = queryClient.getQueryData<{ messages: JmapEmailMessage[] }>(mailQueryKeys.mailboxMessages("inbox"));
    expect(held?.messages.map(({ id, keywords }) => [id, keywords])).toEqual([["m1", { $seen: true }], ["m2", {}]]);
  });

  it("claims nothing about mail it could not check, and finds it with the next snapshot", async () => {
    afterCall = ([name]) => {
      if (name !== "Email/set") return;
      offline = true;
      throw new TypeError("Failed to fetch");
    };
    await move(["m1"]);
    await flush();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(mockToastError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ description: undefined }));
    offline = false;
    afterCall = null;
    await act(async () => { view.moves.trustedRecords("acc", []); });
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);
  });

  it("does not guess where mail was when the answer to its move got lost", async () => {
    server.set("m1", { trash: true });
    await act(async () => view.open(mailboxFor("acc", "trash")));
    server.set("m1", { inbox: true });
    afterCall = ([name]) => {
      if (name !== "Email/set") return;
      afterCall = null;
      throw new TypeError("Failed to fetch");
    };
    await move(["m1"], toWork);
    await flush();
    await undo();
    await flush();
    expect(server.get("m1")).toEqual({ work: true });
    expect(mockToastError).toHaveBeenCalledWith("Could not undo the move.");
    expect(view.moves.isInMailbox("m1", "work")).toBe(true);
  });

  it("undoes the first move when a second one, under way as Undo was pressed, fails", async () => {
    await move(["m1"]);
    await flush();
    const release = holdNextWrite();
    refused.add("m1");
    afterCall = ([name]) => { if (name === "Email/set") refused.clear(); };
    await move(["m1"], toWork);
    await undo(0);
    expect(view.rows).toEqual(["m2", "m3"]);
    await release();
    await flush();
    expect(server.get("m1")).toEqual({ inbox: true });
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(said().at(-1)).toBe("Message restored");
  });

  it("undoes once, however often the button is pressed", async () => {
    await move(["m1"]);
    await flush();
    await undo();
    await undo();
    await flush();
    expect(writes).toHaveLength(2);
    expect(said()).toEqual(["Moved to trash", "Message restored"]);
  });

  it("says so when the mail turns out to be deleted, and never claims that it moved", async () => {
    server.delete("m1");
    refused.add("m1");
    await move(["m1"], toWork);
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(mockToastError).toHaveBeenCalledWith("Failed to move the message.", expect.objectContaining({
      id: (mockToast.mock.calls[0]?.[1] as { id: string }).id,
      action: undefined,
      description: "The message was deleted in the meantime.",
    }));

    server.delete("m2");
    refused = new Set(["m2"]);
    await move(["m2", "m3"], toWork);
    await flush();
    expect(mockToastError).toHaveBeenLastCalledWith("Failed to move the message.", expect.objectContaining({
      id: undefined,
      description: "1 message was deleted in the meantime.",
    }));
  });

  it("says that a move failed even when it does not know the mail", async () => {
    refused.add("m9");
    await move(["m9"]);
    await flush();
    expect(mockToastError).toHaveBeenCalledWith("Failed to move message to trash.", expect.anything());
  });

  it("leaves mail where another device put it since, and restores the rest", async () => {
    await move(["m1", "m2", "m3"]);
    await flush();
    server.set("m1", { work: true });
    server.delete("m3");
    await undo();
    await flush();
    expect(server.get("m1")).toEqual({ work: true });
    expect(server.get("m2")).toEqual({ inbox: true, work: true });
    expect(view.rows).toEqual(["m2"]);
    expect(said().at(-1)).toBe("Restored 1 of 3 messages. The rest were moved or deleted since.");
  });

  it("goes back to the folder the mail is really in when Undo fails", async () => {
    await move(["m1"]);
    await flush();
    offline = true;
    await undo();
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(mockToastError.mock.calls[0]?.[0]).toMatch(/^Could not undo the move\./);

    offline = false;
    expect(server.get("m1")).toEqual({ trash: true });
  });

  it("keeps mail in its folder when neither the move nor its Undo reached the server", async () => {
    const release = holdNextWrite();
    await move(["m1"]);
    await undo();
    offline = true;
    await release();
    await flush();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(said()).toEqual(["Moved to trash"]);
    expect(mockToastError.mock.calls[0]?.[0]).toMatch(/^Could not undo the move\./);
  });

  it("closes the reader on mail that Undo takes out of the open folder", async () => {
    await move(["m1"]);
    await flush();
    await act(async () => view.open(mailboxFor("acc", "trash")));
    expect(view.rows).toEqual(["m1"]);
    await act(async () => view.select("m1"));
    await undo();
    expect(view).toMatchObject({ rows: [], selected: null });
  });

  it("says nothing and shows nothing once another account is open", async () => {
    const release = holdNextWrite();
    refused.add("m1");
    await move(["m1"]);
    await act(async () => { view.moves.reset(); view.open(mailboxFor("other", "inbox")); });
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    await release();
    await flush();
    await undo();
    await flush();
    expect(mockToastError).not.toHaveBeenCalled();
    expect(said()).toEqual(["Moved to trash"]);
    expect(writes).toEqual([{}]);
    expect(asked.map(([, accountId]) => accountId)).toEqual(["acc", "acc"]);
  });

  it("writes nothing into the emptied cache when a move fails after a sign-out from another page", async () => {
    const release = holdNextWrite();
    refused.add("m1");
    await move(["m1"]);
    await act(async () => root.unmount());
    root = createRoot(document.createElement("div"));
    mockUserId = null;
    queryClient.clear();
    await release();
    await undo();
    await flush();
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
    expect(mockToastError).not.toHaveBeenCalled();
    expect(asked).toHaveLength(2);
  });
});

describe("deleting for good", () => {
  it("waits for the moves of that mail, and leaves what is not in Trash after them", async () => {
    refused.add("m1");
    const release = holdNextWrite();
    await move(["m1", "m3"]);
    let done: Promise<void> = Promise.resolve();
    await act(async () => { done = deleteFrom("trash", ["m1", "m3"]); });
    expect([...server.keys()]).toEqual(["m1", "m2", "m3"]);
    await release();
    await act(async () => done);
    expect([...server.keys()]).toEqual(["m1", "m2"]);
    expect(view.rows).toEqual(["m1", "m2"]);
  });

  it("never says that mail was restored when Undo came during the delete", async () => {
    await move(["m1"]);
    await flush();
    const release = holdNextWrite();
    let done: Promise<void> = Promise.resolve();
    await act(async () => { done = deleteFrom("trash", ["m1"]); });
    await undo();
    await release();
    await act(async () => done);
    await flush();
    expect(server.has("m1")).toBe(false);
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(said().at(-1)).toBe("This message was moved or deleted since, so there is nothing to undo.");
  });

  it("counts mail as deleted when only the answer got lost", async () => {
    server.set("m3", { trash: true });
    await act(async () => view.open(mailboxFor("acc", "trash")));
    afterCall = ([name]) => {
      if (name === "Email/set") throw new TypeError("Failed to fetch");
    };
    await act(async () => deleteFrom("trash", ["m3"]));
    expect(onDeleted).toHaveBeenCalledWith(["m3"]);
    expect(view.rows).toEqual([]);
  });

  it("leaves mail that another device took out of Trash", async () => {
    server.set("m3", { trash: true });
    await act(async () => view.open(mailboxFor("acc", "trash")));
    server.set("m3", { inbox: true });
    await act(async () => deleteFrom("trash", ["m3"]));
    expect(server.get("m3")).toEqual({ inbox: true });
    expect(view.rows).toEqual([]);
    expect(view.moves.isInMailbox("m3", "inbox")).toBe(true);
  });

  it("takes the mail out of every list, a search over all folders included", async () => {
    server.set("m3", { trash: true });
    await act(async () => view.open(mailboxFor("acc", "trash")));
    hold("trash", [row("m3")]);
    await act(async () => deleteFrom("trash", ["m3"]));
    expect(view.rows).toEqual([]);
    expect(view.moves.isInMailbox("m3", null)).toBe(false);
    expect(view.moves.isInMailbox("m1", null)).toBe(true);
    expect(heldIds("trash")).toEqual([]);
  });

  it("says nothing about a second press while the first delete is under way", async () => {
    server.set("m3", { trash: true });
    await act(async () => view.open(mailboxFor("acc", "trash")));
    const release = holdNextWrite();
    let done: Promise<void[]> = Promise.resolve([]);
    await act(async () => { done = Promise.all([deleteFrom("trash", ["m3"]), deleteFrom("trash", ["m3"])]); });
    await release();
    await act(async () => { await done; });
    expect(server.has("m3")).toBe(false);
    expect(onDeleted.mock.calls).toEqual([[["m3"]]]);
  });

  it("keeps the mail and passes the error on when the server cannot be reached", async () => {
    await move(["m1"]);
    await flush();
    await act(async () => view.open(mailboxFor("acc", "trash")));
    offline = true;
    await act(async () => { await expect(deleteFrom("trash", ["m1"])).rejects.toThrow(); });
    expect(view.rows).toEqual(["m1"]);
  });
});

describe("emptying a folder", () => {
  it("does not take along mail that is moved there meanwhile, whose Undo still works", async () => {
    server.set("m9", { trash: true });
    const release = holdNextWrite(isDestroy);
    const { done } = await startEmptying();
    await flush();
    await move(["m1"]);
    await flush();
    // It is certain by now what goes, so the move does not wait for the rest.
    expect(writes).toEqual([{ m1: { trash: true } }]);
    await release();
    await expect(done).resolves.toBe(1);
    expect([...server.keys()]).toEqual(["m1", "m2", "m3"]);
    await undo();
    await flush();
    expect(server.get("m1")).toEqual({ inbox: true });
    expect(said().at(-1)).toBe("Message restored");
  });

  it("takes mail along that was on its way there, and holds back only what is moved there while it waits", async () => {
    const release = holdNextWrite();
    await move(["m1"]);
    const { done } = await startEmptying();
    await move(["m2"]);
    await move(["m3"], toWork);
    await flush();
    expect(writes).toEqual([{ m3: { work: true } }]);
    await release();
    await expect(done).resolves.toBe(1);
    await flush();
    expect([...server]).toEqual([["m2", { trash: true }], ["m3", { work: true }]]);
    expect(view.rows).toEqual([]);
  });

  it("neither counts nor hides mail that another device takes out while it empties", async () => {
    server.set("m7", { trash: true }).set("m8", { trash: true }).set("m9", { trash: true });
    await act(async () => view.open(mailboxFor("acc", "trash")));
    hold("inbox", ["m1", "m2", "m3"].map((id) => row(id)));
    // One is gone from Trash before the server lists it, the other right after.
    server.set("m7", { inbox: true });
    afterCall = ([name]) => { if (name === "Email/query") server.set("m8", { inbox: true }); };
    const { done } = await startEmptying();
    await expect(done).resolves.toBe(1);
    await flush();
    expect([...server.keys()]).toEqual(["m1", "m2", "m3", "m7", "m8"]);
    expect(view.rows).toEqual([]);
    expect(heldIds("inbox")).toEqual(["m1", "m2", "m3", "m7", "m8"]);
    expect(["m7", "m8", "m9"].map((id) => view.moves.isInMailbox(id, "inbox"))).toEqual([true, true, false]);
  });

  it("deletes nothing when mail that Undo was taking out is still there", async () => {
    await move(["m1"]);
    await flush();
    const release = holdNextWrite();
    refused.add("m1");
    await undo();
    const { done } = await startEmptying();
    const failed = expect(done).rejects.toThrow("Some mail could not be moved out of this folder");
    await release();
    await failed;
    expect(server.get("m1")).toEqual({ trash: true });
    expect(said()).toEqual(["Moved to trash"]);
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  it("asks first about mail whose move and Undo were never answered", async () => {
    server.set("m9", { trash: true });
    const release = holdNextWrite();
    await move(["m1"]);
    await undo();
    const { done } = await startEmptying();
    const failed = expect(done).rejects.toThrow("Some mail could not be moved out of this folder");
    // The move gets through, but its answer, the check after it and the Undo do not.
    let failures = 0;
    afterCall = ([name]) => {
      if (name === "Email/set" && failures === 0) {
        failures = 1;
        throw new TypeError("Failed to fetch");
      }
    };
    beforeCall = null;
    const { getMessagesByIds } = client;
    const checks = jest.spyOn(client, "getMessagesByIds").mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    checks.mockImplementation((...args) => getMessagesByIds.apply(client, args));
    await release();
    await failed;
    checks.mockRestore();
    expect(server.get("m1")).toEqual({ trash: true });
    expect(server.has("m9")).toBe(true);
  });

  it("still says that an earlier move elsewhere failed", async () => {
    const release = holdNextWrite();
    refused.add("m1");
    await move(["m1"], toWork);
    const { done } = await startEmptying();
    await release();
    await done;
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
    expect(mockToastError).toHaveBeenCalledWith("Failed to move the message.", expect.anything());
  });

  it("clears the folder it emptied and leaves another one that was opened since alone", async () => {
    server.set("m3", { trash: true });
    const inbox = mailboxFor("acc", "inbox");
    await act(async () => { view.open(mailboxFor("acc", "trash")); view.select("m3"); });
    hold("trash", [row("m3")]);
    await startEmptying();
    await flush();
    expect(view).toMatchObject({ rows: [], selected: null });
    expect(heldIds("trash")).toEqual([]);

    server.set("m4", { trash: true });
    const release = holdNextWrite(isDestroy);
    const { done } = await startEmptying();
    await act(async () => { view.open(inbox); view.select("m1"); });
    await release();
    await expect(done).resolves.toBe(1);
    expect(view).toMatchObject({ rows: ["m1", "m2"], selected: "m1" });
  });
});

describe("lists read around a move", () => {
  it("opens a folder although a write never answers, without believing it about that mail", async () => {
    holdNextWrite();
    await move(["m1"]);
    jest.useFakeTimers();
    try {
      const read = view.moves.readSettled(async () => ({ messages: mailboxFor("acc", "inbox").messages }));
      await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
      expect((await read)?.messages).toHaveLength(3);
      expect(view.rows).toEqual(["m2", "m3"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("asks for a page once, however many moves it waited for", async () => {
    const release = holdNextWrite();
    await move(["m1"]);
    await move(["m2"]);
    const page = jest.fn(async () => ({ messages: mailboxFor("acc", "inbox").messages }));
    const read = view.moves.readSettled(page);
    await release();
    await act(async () => { await read; });
    expect((await read)?.messages.map(({ id }) => id)).toEqual(["m3"]);
    expect(page).toHaveBeenCalledTimes(1);
  });

  it("lists mail again whose Undo took longer than a page was willing to wait", async () => {
    await move(["m1"]);
    await flush();
    const release = holdNextWrite();
    await undo();
    // The page read meanwhile has no m1, and the app shows and holds what it read.
    await act(async () => view.open(mailboxFor("acc", "inbox")));
    hold("inbox", [row("m2"), row("m3")]);
    expect(view.rows).toEqual(["m2", "m3"]);
    await release();
    expect(server.get("m1")).toEqual({ inbox: true });
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
  });

  it("reads a page again that was read while a slow write finished", async () => {
    server.set("m9", { trash: true });
    const finish = holdNextWrite(isDestroy);
    const { done } = await startEmptying();
    await flush();
    jest.useFakeTimers();
    let answer: () => void = () => undefined;
    let pages = 0;
    const read = view.moves.readSettled(async () => {
      const { messages } = mailboxFor("acc", "trash");
      pages += 1;
      if (pages === 1) await new Promise<void>((resolve) => { answer = resolve; });
      return { messages };
    });
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    jest.useRealTimers();
    await finish();
    await done;
    await act(async () => { answer(); await read; });
    expect((await read)?.messages).toEqual([]);
  });

  it("believes the newest of two checks, whichever answers last", async () => {
    await move(["m1"]);
    await flush();
    const release: (() => void)[] = [];
    afterCall = null;
    const slow = () => new Promise<void>((resolve) => { release.push(resolve); });
    const check = (folders: Folders) => view.moves.readSettled(async () => {
      const messages = [row("m1", folders)];
      await slow();
      return { messages };
    });
    const first = check({ inbox: true });
    await flush();
    const second = check({ work: true });
    await flush();
    await act(async () => { release[1]?.(); await second; });
    await act(async () => { release[0]?.(); await first; });
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(view.moves.isInMailbox("m1", "work")).toBe(true);
  });

  it("drops a page that answers after the mailbox closed", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const read = view.moves.readSettled(async () => { await held; return { messages: [row("m1")] }; });
    await flush();
    await act(async () => { view.moves.reset(); view.open(null); });
    answer();
    await expect(read).resolves.toBeNull();
    await expect(view.moves.readSettled(async () => ({ messages: [row("m1")] }))).resolves.toBeNull();
  });

  it("takes nothing from a page that is no longer wanted, and does not read it again", async () => {
    await move(["m1"]);
    await flush();
    let isWanted = true;
    let answer: () => void = () => undefined;
    const page = jest.fn(async () => {
      if (page.mock.calls.length === 1) await new Promise<void>((resolve) => { answer = resolve; });
      return { messages: [row("m1")] };
    });
    const read = view.moves.readSettled(page, () => isWanted);
    await flush();
    await move(["m2"]);
    await flush();
    isWanted = false;
    await act(async () => { answer(); await read; });
    await expect(read).resolves.toBeNull();
    expect(page).toHaveBeenCalledTimes(1);
    expect(view.rows).toEqual(["m3"]);
    expect(view.moves.isInMailbox("m1", "inbox")).toBe(false);
  });

  it("asks again about mail in dispute with the next snapshot when it could not be checked", async () => {
    await move(["m1"]);
    await flush();
    server.set("m1", { inbox: true });
    offline = true;
    await act(async () => { view.moves.trustedRecords("acc", [row("m1")]); });
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);
    offline = false;
    await act(async () => { view.moves.trustedRecords("acc", []); });
    await flush();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
  });

  it("takes disputed mail out of the list when the server no longer has it", async () => {
    await move(["m1"]);
    await flush();
    await undo();
    await flush();
    server.delete("m1");
    await act(async () => { view.moves.trustedRecords("acc", [row("m1", { work: true })]); });
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);
  });

  it("lists restored mail from below the pages loaded so far without saying that they reach that far", async () => {
    server.set("m9", { inbox: true });
    const old = { ...row("m9"), receivedAt: "2026-11-01T10:00:00.000Z" };
    queryClient.setQueryData(mailQueryKeys.message("m9"), old);
    const messages = ["m1", "m2", "m3"].map((id) => row(id));
    const paging = { hasMore: true, loadedTo: row("m3") };
    queryClient.setQueryData(mailQueryKeys.mailboxMessages("inbox"), { messages, ...paging });
    await move(["m9"]);
    await flush();
    await undo();
    await flush();
    expect(server.get("m9")).toEqual({ inbox: true });
    expect(view.rows).toEqual(["m1", "m2", "m3", "m9"]);
    expect(queryClient.getQueryData(mailQueryKeys.mailboxMessages("inbox"))).toMatchObject(paging);
  });

  it("does not bring moved mail back from an older snapshot, and shows it when another device does", async () => {
    const release = holdNextWrite();
    const before = row("m1");
    await move(["m1"]);
    await act(async () => { expect(view.moves.trustedRecords("acc", [before, row("m2")])).toEqual([row("m2")]); });
    await release();
    await flush();
    expect(view.rows).toEqual(["m2", "m3"]);

    server.set("m1", { inbox: true });
    await act(async () => { view.moves.trustedRecords("acc", [row("m1")]); });
    await flush();
    expect(view.rows).toEqual(["m1", "m2", "m3"]);
  });

  it("hides moved mail in a list loaded before the move, also in a held folder and a search", async () => {
    const stale = mailboxFor("acc", "inbox");
    await move(["m1"]);
    await flush();
    await act(async () => view.open(stale));
    expect(view.rows).toEqual(["m2", "m3"]);
    expect(view.moves.isInMailbox("m1", "inbox")).toBe(false);
    expect(view.moves.isInMailbox("m1", "trash")).toBe(true);
  });

  it("moves the mail between the lists held for other folders", async () => {
    hold("inbox", ["m1", "m2", "m3"].map((id) => row(id)), true);
    hold("trash", [row("m3", { trash: true })]);
    await move(["m1"]);
    await flush();
    expect([heldIds("inbox"), heldIds("trash")]).toEqual([["m2", "m3"], ["m1", "m3"]]);
    await undo();
    await flush();
    expect([heldIds("inbox"), heldIds("trash")]).toEqual([["m1", "m2", "m3"], ["m3"]]);
  });

  it("reads a page again when a move began meanwhile, so the page cannot be older than the move", async () => {
    const pages: string[][] = [];
    let answerFirst: () => void = () => undefined;
    const first = new Promise<void>((resolve) => { answerFirst = resolve; });
    const read = view.moves.readSettled(async () => {
      const messages = mailboxFor("acc", "inbox").messages;
      pages.push(messages.map((message) => message.id));
      if (pages.length === 1) await first;
      return { messages };
    });
    await flush();
    await move(["m1"]);
    await flush();
    await act(async () => { answerFirst(); });
    await act(async () => { await read; });
    expect(pages).toEqual([["m1", "m2", "m3"], ["m2", "m3"]]);
    expect((await read)?.messages.map((message) => message.id)).toEqual(["m2", "m3"]);
  });
});
