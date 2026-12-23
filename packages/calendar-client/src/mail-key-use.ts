import { base64ToBytes } from "@workspace/calendar-core/byte-encoding";
import {
  chunkArray,
  classifyMessageEncryption,
  extractPgpMimeCiphertextBlobId,
  isPgpAttachment,
  PGP_MESSAGE_BEGIN,
  type JmapBodyStructure,
  type JmapEmailMessage,
  type JmapMethodCallLike,
  type MailKeyUse,
  type MailStartUse,
} from "@workspace/calendar-core";

/** `older` opens only with a retired key; `unknown` could not be told and so may depend on one. */
export type KeyUseCount = { total: number; older: number; unknown: number };
/** `complete` is false when the mailbox kept changing faster than it could be read. */
export type MailKeyUseCount = KeyUseCount & { complete: boolean };

const PAGE = 32;
const QUERY_PAGE = 5000;
/** The first size holds mail to one or two post-quantum recipients; only a longer list is read again. */
const PREFIX_BYTES = [4_096, 32_768, 262_144];
/** Inline PGP text is looked for this far, and a message with more text is read again on its own. */
const TEXT_BYTES = 262_144;
const LONG_TEXT_BYTES = 8_388_608;
/** More armoured messages than this in one mail are never written by hand, only to keep the check busy. */
const MAX_ARMORED = 32;
const MAX_ROUNDS = 5;

type Input = {
  accountId: string;
  /** Runs where the unlocked mail keys live and never returns anything but which of them opens each start. */
  readUse: (starts: Uint8Array[]) => Promise<MailStartUse[]>;
  signal: AbortSignal;
  onProgress?: (count: MailKeyUseCount) => void;
  call: (methodCalls: JmapMethodCallLike[]) => Promise<JmapMethodCallLike[]>;
};

function result<T>(responses: JmapMethodCallLike[], method: string): T {
  const found = responses.find(([name]) => name === method);
  if (!found) throw new Error(`The mail server did not answer ${method}.`);
  return found[1] as T;
}

/** Every message id beside the state it was read at; ids are read again when a change shifted the pages. */
async function allMessages({ accountId, call }: Input) {
  for (let round = 1; ; round += 1) {
    const ids = new Set<string>();
    let state = "";
    let queryState: string | undefined;
    let shifted = false;
    for (;;) {
      const responses = await call([
        ["Email/get", { accountId, ids: [], properties: ["id"] }, "s"],
        [
          "Email/query",
          {
            accountId,
            sort: [{ property: "receivedAt", isAscending: true }],
            position: ids.size,
            limit: QUERY_PAGE,
            calculateTotal: true,
          },
          "q",
        ],
      ]);
      state ||= result<{ state: string }>(responses, "Email/get").state;
      const page = result<{ ids: string[]; queryState: string; total: number }>(
        responses,
        "Email/query",
      );
      queryState ??= page.queryState;
      shifted ||= queryState !== page.queryState;
      const before = ids.size;
      for (const id of page.ids) ids.add(id);
      if (shifted || ids.size >= page.total || ids.size === before) {
        shifted ||= ids.size < page.total;
        break;
      }
    }
    if (!shifted || round === MAX_ROUNDS)
      return { ids: [...ids], state, complete: !shifted };
  }
}

/** The ciphertext of every PGP/MIME layer, one nested beside other parts included; null when it names no blob. */
function sealedLayers(part: JmapBodyStructure | undefined): (string | null)[] {
  return part?.type?.toLowerCase() === "multipart/encrypted"
    ? [extractPgpMimeCiphertextBlobId(part)]
    : (part?.subParts ?? []).flatMap(sealedLayers);
}

const textsOf = (message: JmapEmailMessage) =>
  Object.values(message.bodyValues ?? {});
const hasMoreText = (message: JmapEmailMessage) =>
  textsOf(message).some(({ isTruncated }) => isTruncated);

/** Every place a message keeps ciphertext, because each can need a different key. */
function ciphertext(message: JmapEmailMessage) {
  const attachments = message.attachments ?? [];
  // A relay can flatten PGP/MIME, which leaves its notice beside ciphertext without a telling name.
  const layers = sealedLayers(message.bodyStructure);
  const announced =
    layers.length === 0 &&
    attachments.some(
      ({ type }) => type?.toLowerCase() === "application/pgp-encrypted",
    );
  // The reader opens only the first armoured message, but one quoted after it still needs its key.
  const texts = textsOf(message).flatMap(({ value = "" }) =>
    value
      .replace(/^(?:[ \t]*>)+ ?/gm, "")
      .split(PGP_MESSAGE_BEGIN)
      .slice(1, MAX_ARMORED + 2)
      .map((rest) => PGP_MESSAGE_BEGIN + rest),
  );
  return {
    texts: texts.slice(0, MAX_ARMORED),
    layers,
    files:
      classifyMessageEncryption(message) === "plain"
        ? []
        : attachments.flatMap((part) =>
            part.blobId &&
            (isPgpAttachment(part) ||
              (announced &&
                part.type?.toLowerCase() === "application/octet-stream"))
              ? [part.blobId]
              : [],
          ),
    announced,
    unread: hasMoreText(message) || texts.length > MAX_ARMORED,
  };
}

/** The use of each blob, reading only its first bytes; one that is no encrypted message is left out. */
async function blobUse(input: Input, blobIds: string[]) {
  const use = new Map<string, MailKeyUse>();
  let pending = [...new Set(blobIds)];
  for (const length of PREFIX_BYTES) {
    const cut: string[] = [];
    for (const ids of chunkArray(pending, PAGE)) {
      const { list = [] } = result<{
        list?: { id: string; "data:asBase64"?: string | null }[];
      }>(
        await input.call([
          [
            "Blob/get",
            {
              accountId: input.accountId,
              ids,
              offset: 0,
              length,
              properties: ["id", "data:asBase64"],
            },
            "b",
          ],
        ]),
        "Blob/get",
      );
      const read = list.flatMap(({ id, "data:asBase64": data }) =>
        data ? [{ id, start: base64ToBytes(data) }] : [],
      );
      const found = await input.readUse(read.map(({ start }) => start));
      const uses = new Map(read.map(({ id }, index) => [id, found[index]]));
      for (const id of ids) {
        const answer = uses.get(id) ?? "unknown";
        if (answer === "cut") cut.push(id);
        else if (answer !== "not_encrypted") use.set(id, answer);
      }
    }
    pending = cut;
    if (pending.length === 0) break;
  }
  for (const id of pending) use.set(id, "unknown");
  return use;
}

async function readMessages(
  input: Input,
  ids: string[],
  maxBodyValueBytes: number,
): Promise<JmapEmailMessage[]> {
  const { list = [] } = result<{ list?: JmapEmailMessage[] }>(
    await input.call([
      [
        "Email/get",
        {
          accountId: input.accountId,
          ids,
          properties: [
            "id",
            "bodyStructure",
            "textBody",
            "htmlBody",
            "bodyValues",
            "attachments",
          ],
          fetchTextBodyValues: true,
          maxBodyValueBytes,
        },
        "g",
      ],
    ]),
    "Email/get",
  );
  return list;
}

/** What each message still on the server needs; readable mail needs no key. */
async function pageUse(input: Input, ids: string[]) {
  const sources: ({ id: string } & ReturnType<typeof ciphertext>)[] = [];
  for (const message of await readMessages(input, ids, TEXT_BYTES)) {
    const [whole = message] = hasMoreText(message)
      ? await readMessages(input, [message.id], LONG_TEXT_BYTES)
      : [];
    sources.push({ id: message.id, ...ciphertext(whole) });
  }
  const blobs = await blobUse(
    input,
    sources.flatMap(({ layers, files }) =>
      [...layers, ...files].filter((id): id is string => id !== null),
    ),
  );
  const found = new Map<string, MailKeyUse>();
  for (const source of sources) {
    const { id, texts, layers, files } = source;
    // A layer that says it is encrypted but shows no recipients cannot be cleared; a file may just carry the name.
    const uses: (MailStartUse | undefined)[] = [
      ...layers.map((layer) => (layer && blobs.get(layer)) || "unknown"),
      ...files.map((file) => blobs.get(file)),
    ];
    // Text that was never read, or a notice without the ciphertext it announces, clears nothing.
    if (source.unread || (source.announced && !uses.some(Boolean)))
      uses.push("unknown");
    if (texts.length > 0) {
      input.signal.throwIfAborted();
      const answers = await input.readUse(
        texts.map((text) => new TextEncoder().encode(text)),
      );
      for (const answer of answers)
        uses.push(
          answer === "current" || answer === "older" ? answer : "unknown",
        );
    }
    found.set(
      id,
      uses.includes("unknown")
        ? "unknown"
        : uses.includes("older")
          ? "older"
          : "current",
    );
  }
  return found;
}

/** Counts, across every folder, the mail whose outer encryption only an earlier key opens; content under an id never changes. */
export async function countMailKeyUse(input: Input): Promise<MailKeyUseCount> {
  const count: MailKeyUseCount = {
    total: 0,
    older: 0,
    unknown: 0,
    complete: false,
  };
  const start = await allMessages(input);
  const seen = new Map<string, MailKeyUse>();
  const tally = (use: MailKeyUse, by: 1 | -1) => {
    count.total += by;
    if (use !== "current") count[use] += by;
  };
  let { state, ids } = start;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const fresh = ids.filter((id) => !seen.has(id));
    for (const page of chunkArray(fresh, PAGE)) {
      for (const [id, use] of await pageUse(input, page)) {
        seen.set(id, use);
        tally(use, 1);
      }
      input.onProgress?.({ ...count });
    }
    // Mail that arrived meanwhile is counted and deleted mail is not, so the totals describe one finished moment.
    const changes = result<{
      created?: string[];
      destroyed?: string[];
      newState: string;
      hasMoreChanges?: boolean;
    }>(
      await input.call([
        [
          "Email/changes",
          { accountId: input.accountId, sinceState: state, maxChanges: 500 },
          "c",
        ],
      ]),
      "Email/changes",
    );
    for (const id of changes.destroyed ?? []) {
      const use = seen.get(id);
      if (use && seen.delete(id)) tally(use, -1);
    }
    ids = changes.created ?? [];
    state = changes.newState;
    if (ids.length === 0 && !changes.hasMoreChanges)
      return { ...count, complete: start.complete };
  }
  return count;
}
