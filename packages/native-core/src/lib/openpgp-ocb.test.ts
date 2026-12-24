/// <reference path="./openpgp-dist.d.ts" />
import { join } from "node:path";
import * as patched from "openpgp/dist/openpgp.mjs";

// The library's Node build is left unpatched, so it checks the patched cipher independently.
const original: typeof patched = jest.requireActual(
  join(__dirname, "../../../../node_modules/openpgp/dist/node/openpgp.min.cjs"),
);

const password = "invented passphrase";

async function seal(library: typeof patched, text: string) {
  return library.encrypt({
    message: await library.createMessage({ text }),
    passwords: [password],
    format: "binary",
    config: {
      aeadProtect: true,
      preferredAEADAlgorithm: library.enums.aead.ocb,
      preferredSymmetricAlgorithm: library.enums.symmetric.aes256,
      aeadChunkSizeByte: 0,
    },
  });
}

async function open(library: typeof patched, binaryMessage: Uint8Array) {
  const { data } = await library.decrypt({
    message: await library.readMessage({ binaryMessage }),
    passwords: [password],
  });
  return data;
}

describe("the patched AES-OCB cipher", () => {
  it.each([0, 1, 15, 16, 17, 64, 1000, 5000])(
    "reads and writes the same mail as the original library at %i characters",
    async (length) => {
      const text = "Invented mail text. ".repeat(250).slice(0, length);
      expect(await open(patched, await seal(original, text))).toBe(text);
      expect(await open(original, await seal(patched, text))).toBe(text);
    },
  );

  it("refuses a message changed on the way", async () => {
    const sealed = await seal(patched, "Invented mail text. ".repeat(50));
    const changed = sealed.slice();
    changed[changed.length - 200] = (changed[changed.length - 200] ?? 0) ^ 1;
    await expect(open(patched, changed)).rejects.toThrow();
  });
});
