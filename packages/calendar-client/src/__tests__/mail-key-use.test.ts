import { describe, expect, it, jest } from "@jest/globals";
import type {
  JmapMethodCallLike,
  MailStartUse,
} from "@workspace/calendar-core";
import { countMailKeyUse, type MailKeyUseCount } from "../mail-key-use";

type Stored = {
  id: string;
  /** `nested` keeps its encrypted layer beside a readable text, `later` its encrypted text after one, `quoted` after another encrypted one and `long` far down; `flat` lost the structure around its layer and `flood` repeats itself to keep the check busy. */
  kind: "plain" | "sealed" | "inline" | "nested" | "later" | "quoted" | "long" | "flat" | "flat-inline" | "flood";
  use: MailStartUse;
  /** What an encrypted file attached beside the text needs. */
  file?: MailStartUse;
};

/** A mailbox whose ciphertext is a word naming the answer the device would give for it. */
function mailbox(initial: Stored[]) {
  const stored = [...initial];
  let created: string[] = [];
  let destroyed: string[] = [];
  let queryState = 0;
  const calls: [string, Record<string, unknown>][] = [];
  const answer = (name: string, args: Record<string, unknown>): unknown => {
    const ids = args.ids as string[];
    switch (name) {
      case "Email/query": {
        const position = Number(args.position);
        return {
          ids: stored.slice(position, position + 2).map(({ id }) => id),
          total: stored.length,
          queryState: String(queryState),
        };
      }
      case "Email/get":
        return {
          state: "s0",
          list: stored
            .filter(({ id }) => ids.includes(id))
            .map(({ id, kind, use, file }) => {
              const layer = {
                type: "multipart/encrypted",
                subParts: [
                  { type: "application/pgp-encrypted", blobId: `v-${id}` },
                  { type: "application/octet-stream", blobId: `b-${id}` },
                ],
              };
              const text = { type: "text/plain" };
              const armor = `-----BEGIN PGP MESSAGE-----${use}`;
              const armored = { value: armor };
              const first = {
                inline: armored,
                quoted: { value: `-----BEGIN PGP MESSAGE-----current\n> ${armor}` },
                flood: { value: armor.repeat(5_000) },
                "flat-inline": { value: "-----BEGIN PGP MESSAGE-----current" },
                long:
                  Number(args.maxBodyValueBytes) > 1_000_000
                    ? { value: `Invented${armor}`, isTruncated: use === "cut" }
                    : { value: "Invented", isTruncated: true },
              }[kind as string];
              return {
                id,
                attachments: [
                  ...(file
                    ? [{ name: "plan.pgp", type: "application/octet-stream", blobId: `f-${id}` }]
                    : []),
                  ...(kind === "nested" || kind.startsWith("flat") ? layer.subParts : []),
                ],
                bodyStructure:
                  kind === "sealed"
                    ? layer
                    : kind === "nested"
                      ? { type: "multipart/mixed", subParts: [text, layer] }
                      : text,
                textBody: [
                  { partId: "1", ...text },
                  { partId: "2", ...text },
                ],
                bodyValues: {
                  "1": first ?? { value: "Invented" },
                  "2": kind === "later" ? armored : { value: "Invented" },
                },
              };
            }),
        };
      case "Blob/get":
        return {
          list: stored
            .flatMap(({ id, use, file }) => [
              { id: `b-${id}`, use },
              { id: `v-${id}`, use: "not_encrypted" },
              ...(file ? [{ id: `f-${id}`, use: file }] : []),
            ])
            .filter(({ id }) => ids.includes(id))
            .map(({ id, use }) => ({
              id,
              "data:asBase64": Buffer.from(
                use === "cut" && Number(args.length) > 100_000 ? "older" : use,
              ).toString("base64"),
            })),
        };
      default: {
        const answer = { created, destroyed, newState: "s1" };
        created = [];
        destroyed = [];
        return answer;
      }
    }
  };
  return {
    calls,
    arrive: (message: Stored) => {
      stored.push(message);
      created.push(message.id);
      queryState += 1;
    },
    remove: (id: string) => {
      stored.splice(stored.findIndex((message) => message.id === id), 1);
      destroyed.push(id);
    },
    call: jest.fn(async (methodCalls: JmapMethodCallLike[]) =>
      methodCalls.map(([name, args, id]): JmapMethodCallLike => {
        calls.push([name, args]);
        return [name, answer(name, args) as Record<string, unknown>, id];
      }),
    ),
    readUse: async (starts: Uint8Array[]) =>
      starts.map(
        (start) =>
          new TextDecoder()
            .decode(start)
            .replace("-----BEGIN PGP MESSAGE-----", "")
            .trim() as MailStartUse,
      ),
  };
}

const count = (
  box: ReturnType<typeof mailbox>,
  signal = new AbortController().signal,
  onProgress?: (count: MailKeyUseCount) => void,
) => countMailKeyUse({ accountId: "a", signal, onProgress, ...box });

describe("counting which mail still needs an earlier key", () => {
  it("counts every message once, reads further when recipients are cut off and never clears what it cannot tell", async () => {
    const box = mailbox([
      { id: "1", kind: "plain", use: "not_encrypted" },
      { id: "2", kind: "sealed", use: "current" },
      { id: "3", kind: "sealed", use: "older" },
      { id: "4", kind: "sealed", use: "cut" },
      { id: "5", kind: "sealed", use: "unknown" },
      { id: "6", kind: "sealed", use: "not_encrypted" },
      { id: "7", kind: "inline", use: "older" },
      { id: "8", kind: "inline", use: "cut" },
    ]);
    expect(await count(box)).toEqual({
      total: 8,
      older: 3,
      unknown: 3,
      complete: true,
    });
    expect(box.calls.every(([name]) => !name.endsWith("/set"))).toBe(true);
  });

  it("reads the encrypted file beside encrypted text, which can need another key", async () => {
    const box = mailbox([
      { id: "1", kind: "inline", use: "current", file: "older" },
      { id: "2", kind: "inline", use: "current", file: "current" },
      { id: "3", kind: "sealed", use: "current", file: "unknown" },
    ]);
    expect(await count(box)).toEqual({ total: 3, older: 1, unknown: 1, complete: true });
  });

  it("finds ciphertext beside or after readable text", async () => {
    const box = mailbox([
      { id: "1", kind: "nested", use: "older" },
      { id: "2", kind: "nested", use: "current" },
      { id: "3", kind: "nested", use: "not_encrypted" },
      { id: "4", kind: "later", use: "older" },
      { id: "5", kind: "later", use: "current" },
    ]);
    expect(await count(box)).toEqual({ total: 5, older: 2, unknown: 1, complete: true });
  });

  it("finds a quoted message, one far down a long text and one whose structure a relay removed", async () => {
    const box = mailbox([
      { id: "1", kind: "quoted", use: "older" },
      { id: "2", kind: "quoted", use: "current" },
      { id: "3", kind: "long", use: "older" },
      { id: "4", kind: "long", use: "current" },
      { id: "5", kind: "long", use: "cut" },
      { id: "6", kind: "flat", use: "older" },
      { id: "7", kind: "flat", use: "current" },
      { id: "8", kind: "flat", use: "not_encrypted" },
      { id: "9", kind: "flat-inline", use: "not_encrypted" },
      { id: "10", kind: "flat-inline", use: "older" },
    ]);
    expect(await count(box)).toEqual({ total: 10, older: 4, unknown: 3, complete: true });
  });

  it("does not let one message full of markers keep the device busy", async () => {
    const box = mailbox([{ id: "1", kind: "flood", use: "current" }]);
    const read = jest.spyOn(box, "readUse");
    expect(await count(box)).toEqual({ total: 1, older: 0, unknown: 1, complete: true });
    const starts = read.mock.calls.reduce((sum, [batch]) => sum + batch.length, 0);
    expect(starts).toBeLessThanOrEqual(32);
  });

  it("leaves out mail deleted during the count", async () => {
    const box = mailbox([
      { id: "1", kind: "sealed", use: "older" },
      { id: "2", kind: "sealed", use: "unknown" },
      { id: "3", kind: "sealed", use: "current" },
    ]);
    let left = ["1", "2"];
    const result = await count(box, undefined, () => {
      left.forEach(box.remove);
      left = [];
    });
    expect(result).toEqual({ total: 1, older: 0, unknown: 0, complete: true });
  });

  it("includes mail that arrives during the count", async () => {
    const box = mailbox([{ id: "1", kind: "sealed", use: "current" }]);
    const result = await count(box, undefined, ({ total }) => {
      if (total === 1) box.arrive({ id: "2", kind: "sealed", use: "older" });
    });
    expect(result).toEqual({ total: 2, older: 1, unknown: 0, complete: true });
  });

  it("does not call itself complete while the mailbox keeps changing", async () => {
    const box = mailbox([{ id: "1", kind: "sealed", use: "current" }]);
    let next = 2;
    const result = await count(box, undefined, () =>
      box.arrive({ id: String(next++), kind: "sealed", use: "current" }),
    );
    expect(result.complete).toBe(false);
  });

  it("stops at the first request after it is cancelled", async () => {
    const controller = new AbortController();
    const box = mailbox([{ id: "1", kind: "sealed", use: "current" }]);
    const call = box.call.getMockImplementation();
    if (!call) throw new Error("Missing mailbox");
    box.call.mockImplementation(async (methodCalls) => {
      controller.signal.throwIfAborted();
      if (methodCalls.some(([name]) => name === "Blob/get")) controller.abort();
      return call(methodCalls);
    });
    await expect(count(box, controller.signal)).rejects.toThrow();
    expect(box.calls.at(-1)?.[0]).toBe("Blob/get");
  });
});
