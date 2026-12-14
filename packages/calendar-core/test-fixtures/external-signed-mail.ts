import * as openpgp from "openpgp";

/** An outside sender's folded PGP/MIME envelope, generated independently of the Solace writer. */
export async function externalSignedMail() {
  const email = "sender@example.test";
  const { publicKey, privateKey } = await openpgp.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ email }],
    date: new Date("2023-01-01T00:00:00Z"),
    format: "object",
  });
  const fingerprint = publicKey.getFingerprint().toUpperCase();
  const sign = async (attach: boolean) => {
    const content = [
      'Content-Type: multipart/mixed; boundary="m"',
      "",
      "--m",
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "<!DOCTYPE html><html><body><p>Hi</p></body></html>",
      ...(attach
        ? [
            "--m",
            "Content-Type: application/pgp-keys;",
            ' name="publickey - sender - 1234.asc"',
            "Content-Disposition: attachment",
            "Content-Transfer-Encoding: base64",
            "",
            btoa(publicKey.armor()),
          ]
        : []),
      "--m--",
      "",
    ].join("\r\n");
    const signature = await openpgp.sign({
      message: await openpgp.createMessage({ binary: new TextEncoder().encode(content) }),
      signingKeys: privateKey,
      detached: true,
    });
    return [
      "Content-Type: multipart/signed;",
      ' protocol="application/pgp-signature"; boundary="s"; micalg=pgp-sha512',
      "",
      "--s",
      content,
      "--s",
      'Content-Type: application/pgp-signature; name="signature.asc"',
      "Content-Disposition: attachment",
      "",
      signature.trim(),
      "--s--",
    ].join("\r\n");
  };
  const older = [
    'Content-Type: multipart/mixed; boundary="stored"',
    "",
    "--stored",
    "Content-Type: text/plain",
    "",
    "An old message",
    "--stored",
    "Content-Type: application/octet-stream",
    'Content-Disposition: attachment; filename="publickey - sender - 0123"',
    "Content-Transfer-Encoding: base64",
    "",
    btoa(publicKey.armor()),
    "--stored--",
    "",
  ].join("\r\n");
  return { email, fingerprint, privateKey, older, initial: await sign(true), later: await sign(false) };
}
