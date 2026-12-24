import * as openpgp from "openpgp";
import { loadStalwart110MailFixtures } from "../../test-fixtures/stalwart-1.1.0-mail/fixture-loader";
import { encryptMailForRecipients } from "../mail-pgp-encryption";
import { readMailKeyUse } from "../mail-key-use";
import { generatePostQuantumMailKey } from "../mail-key-rotation";

const fixtures = loadStalwart110MailFixtures();
const bytes = (text: string) => new TextEncoder().encode(text);

const privateKeys = (...names: string[]) =>
  Promise.all(
    names.map((name) =>
      openpgp.readPrivateKey({
        armoredKey: fixtures.keyFor(name).privateKeyArmored,
      }),
    ),
  );
const use = (start: Uint8Array, keys: openpgp.PrivateKey[]) =>
  readMailKeyUse(start, keys, openpgp);

async function sealedLikeSolace(recipients: openpgp.PrivateKey[]) {
  const signingKey = recipients[0];
  if (!signingKey) throw new Error("Missing synthetic key");
  const { armoredMessage } = await encryptMailForRecipients(
    {
      plaintext: "Invented",
      recipientPublicKeysArmored: recipients.map((key) =>
        key.toPublic().armor(),
      ),
    },
    { signingKey, isCurrent: () => true },
    { ...openpgp, encrypt: (input) => openpgp.encrypt(input) },
  );
  return bytes(armoredMessage);
}

describe("mail key use read from a message's first bytes", () => {
  it.each(fixtures.records.filter((record) => record.usable))(
    "agrees with who can open $name, stored by the real mail server",
    async (record) => {
      const stored = bytes(fixtures.readCiphertext(record)).slice(0, 4096);
      const owner = record.owner;
      expect(await use(stored, await privateKeys(owner, "unrelated"))).toBe(
        "current",
      );
      expect(await use(stored, await privateKeys("unrelated", owner))).toBe(
        "older",
      );
      expect(await use(stored, await privateKeys("unrelated"))).toBe("unknown");
    },
  );

  it("finds the key behind the hidden post-quantum recipients Solace writes", async () => {
    const [previous, other] = await privateKeys("ecc", "sender");
    if (!previous || !other) throw new Error("Missing synthetic keys");
    const passphrase = "invented passphrase";
    const created = await generatePostQuantumMailKey(
      { userIDs: [{ name: "", email: "invented@solace.test" }], passphrase },
      openpgp,
    );
    const current = await openpgp.decryptKey({
      privateKey: await openpgp.readPrivateKey({
        armoredKey: created.privateKey,
      }),
      passphrase,
    });
    const keys = [current, previous];
    expect(await use(await sealedLikeSolace([other, current]), keys)).toBe(
      "current",
    );
    expect(await use(await sealedLikeSolace([other, previous]), keys)).toBe(
      "older",
    );
    expect(await use(await sealedLikeSolace([other]), keys)).toBe("unknown");
  });

  it("asks for more instead of deciding when the recipients are cut off", async () => {
    const [previous, current] = await privateKeys("sender", "ecc");
    if (!previous || !current) throw new Error("Missing synthetic keys");
    const whole = await sealedLikeSolace([previous, current]);
    const answers = new Set<string>();
    for (let end = 28; end < whole.length; end += 9)
      answers.add(await use(whole.slice(0, end), [current, previous]));
    // The retired key comes first in the message, so "older" would be a wrong answer.
    expect([...answers].sort()).toEqual(["current", "cut"]);
  });

  it("takes signatures, keys and other files for what they are", async () => {
    const keys = await privateKeys("ecc");
    for (const other of [
      "-----BEGIN PGP SIGNATURE-----\n\nwsBz\n-----END PGP SIGNATURE-----",
      "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nxjME\n-----END PGP PUBLIC KEY BLOCK-----",
      "%PDF-1.7",
    ])
      expect(await use(bytes(other), keys)).toBe("not_encrypted");
  });
});
