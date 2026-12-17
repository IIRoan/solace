import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as openpgp from "openpgp";
import * as z from "@workspace/calendar-core/zod";

const fixtureDir = join(
  __dirname,
  "../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-pq",
);
const fixture = z
  .object({
    syntheticOnly: z.literal(true),
    expected: z.object({
      text: z.string(),
      html: z.string(),
      attachmentName: z.string(),
      attachmentText: z.string(),
    }),
    publicKeyArmored: z.string(),
    privateKeyArmored: z.string(),
  })
  .parse(JSON.parse(readFileSync(join(fixtureDir, "key.json"), "utf8")));
const delivery = readFileSync(join(fixtureDir, "delivery.eml"), "utf8");
const armoredMessage =
  /-----BEGIN PGP MESSAGE-----[\s\S]+?-----END PGP MESSAGE-----/.exec(
    delivery,
  )?.[0] ?? "";

let response: unknown;
const scope: {
  onmessage:
    | ((event: {
        data: { requestId: number; type: string; payload?: unknown };
      }) => Promise<void>)
    | null;
  postMessage: (value: unknown) => void;
} = {
  onmessage: null,
  postMessage: (value) => {
    response = value;
  },
};
const originalSelf = Object.getOwnPropertyDescriptor(globalThis, "self");
let requestId = 0;

async function workerCommand(type: string, payload?: unknown) {
  if (!scope.onmessage) throw new Error("Worker did not register its handler");
  await scope.onmessage({ data: { requestId: ++requestId, type, payload } });
  const result = z
    .object({ error: z.string().optional(), payload: z.unknown().optional() })
    .parse(response);
  if (result.error) throw new Error(result.error);
  return result.payload;
}

beforeAll(async () => {
  Object.defineProperty(globalThis, "self", {
    configurable: true,
    value: scope,
  });
  await import("@/workers/mail-crypto.worker");
});

afterAll(async () => {
  await workerCommand("CLEAR_ACTIVE_VAULT");
  if (originalSelf) Object.defineProperty(globalThis, "self", originalSelf);
  else Reflect.deleteProperty(globalThis, "self");
});

it("opens mail Stalwart 1.1.0 encrypted at rest to an ML-KEM-768+X25519 key through the worker", async () => {
  const message = await openpgp.readMessage({ armoredMessage });
  const algorithms = message.packets
    .filter(
      (packet) => packet instanceof openpgp.PublicKeyEncryptedSessionKeyPacket,
    )
    .map((packet) => Reflect.get(packet, "publicKeyAlgorithm"));
  expect(algorithms).toEqual([35]);
  // SEIPDv2 carries the cipher itself, so a v6 recipient packet's session key names no algorithm.
  const sealed = message.packets.filter(
    (packet) =>
      packet instanceof openpgp.SymEncryptedIntegrityProtectedDataPacket,
  );
  expect(
    sealed.map((packet) => [
      Reflect.get(packet, "version"),
      Reflect.get(packet, "cipherAlgorithm"),
      Reflect.get(packet, "aeadAlgorithm"),
    ]),
  ).toEqual([[2, openpgp.enums.symmetric.aes256, openpgp.enums.aead.ocb]]);
  const privateKey = await openpgp.readPrivateKey({
    armoredKey: fixture.privateKeyArmored,
  });

  const protectedKey = await openpgp.encryptKey({
    privateKey,
    passphrase: "SYNTHETIC-FIXTURE-ONLY",
  });
  await workerCommand("LOAD_ACTIVE_VAULT", {
    privateKeyArmored: protectedKey.armor(),
    privateKeyPassphrase: "SYNTHETIC-FIXTURE-ONLY",
    publicKeyArmored: fixture.publicKeyArmored,
  });
  const result = z
    .object({
      plaintext: z.string().nullable(),
      html: z.string().nullable(),
      truncated: z.boolean(),
      attachments: z.array(
        z.object({
          filename: z.string().nullable(),
          content: z.instanceof(Uint8Array),
        }),
      ),
    })
    .parse(await workerCommand("DECRYPT_PGP_MESSAGE", { armoredMessage }));
  expect(result.truncated).toBe(false);
  expect(result.plaintext).toBe(fixture.expected.text);
  expect(result.html).toBe(fixture.expected.html);
  expect(
    result.attachments.map((attachment) => [
      attachment.filename,
      new TextDecoder().decode(attachment.content),
    ]),
  ).toEqual([
    [fixture.expected.attachmentName, fixture.expected.attachmentText],
  ]);
});
