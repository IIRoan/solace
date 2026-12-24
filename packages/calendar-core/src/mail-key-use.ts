import { base64ToBytes } from "./byte-encoding";
import { PGP_MESSAGE_BEGIN } from "./mail-pgp-layers";

const RECIPIENT = 1;
/** Skipped on the way to the encrypted data: a password-sealed session key, a marker and padding. */
const PASSED_OVER = new Set([3, 10, 21]);
const ENCRYPTED_DATA = new Set([9, 18, 20]);
/** The longest header an encrypted-data packet has: version, cipher, mode, chunk size and a 32-byte salt. */
const DATA_HEADER_BYTES = 36;

/** `older` opens only with an earlier key; `unknown` opens with none held here, so nothing proves it is safe. */
export type MailKeyUse = "current" | "older" | "unknown";
/** `cut` means the bytes end before the last recipient; `not_encrypted` that they are no encrypted message. */
export type MailStartUse = MailKeyUse | "cut" | "not_encrypted";

/** Armor may be cut off anywhere, so only whole groups of four characters are decoded. */
function dearmor(start: Uint8Array): Uint8Array | null {
  const text = new TextDecoder().decode(start);
  const begin = text.indexOf(PGP_MESSAGE_BEGIN);
  if (begin < 0) return text.trimStart().startsWith("-----BEGIN") ? null : start;
  const body = /\r?\n[ \t]*\r?\n([A-Za-z0-9+/\r\n]*)/.exec(
    text.slice(begin + PGP_MESSAGE_BEGIN.length),
  )?.[1];
  const base64 = body?.replace(/[\r\n]/g, "") ?? "";
  return base64ToBytes(base64.slice(0, base64.length - (base64.length % 4)));
}

function packetAt(bytes: DataView, at: number) {
  const header = bytes.getUint8(at);
  if (!(header & 0x80)) return null;
  if (header & 0x40) {
    const tag = header & 0x3f;
    const first = bytes.getUint8(at + 1);
    if (first < 192) return { tag, body: at + 2, length: first };
    if (first < 224)
      return {
        tag,
        body: at + 3,
        length: ((first - 192) << 8) + bytes.getUint8(at + 2) + 192,
      };
    return first === 255
      ? { tag, body: at + 6, length: bytes.getUint32(at + 2) }
      : { tag, body: at + 2, length: Infinity };
  }
  const tag = (header >> 2) & 15;
  const size = header & 3;
  if (size === 0) return { tag, body: at + 2, length: bytes.getUint8(at + 1) };
  if (size === 1) return { tag, body: at + 3, length: bytes.getUint16(at + 1) };
  return size === 2
    ? { tag, body: at + 5, length: bytes.getUint32(at + 1) }
    : { tag, body: at + 1, length: Infinity };
}

/** Every recipient packet followed by the header of the data they open, which is all OpenPGP needs to open a session key. */
function recipientsOf(
  start: Uint8Array,
): Uint8Array | "cut" | "not_encrypted" {
  const decoded = dearmor(start);
  if (!decoded) return "not_encrypted";
  const bytes = new DataView(
    decoded.buffer,
    decoded.byteOffset,
    decoded.byteLength,
  );
  let recipients = 0;
  let at = 0;
  while (at < decoded.byteLength) {
    let packet: ReturnType<typeof packetAt>;
    try {
      packet = packetAt(bytes, at);
    } catch {
      return "cut";
    }
    if (packet && ENCRYPTED_DATA.has(packet.tag)) {
      const header = decoded.subarray(
        packet.body,
        packet.body + Math.min(packet.length, DATA_HEADER_BYTES),
      );
      return Uint8Array.from([
        ...decoded.subarray(0, at),
        0xc0 | packet.tag,
        header.byteLength,
        ...header,
      ]);
    }
    if (packet?.tag === RECIPIENT) recipients += 1;
    else if (!packet || !PASSED_OVER.has(packet.tag))
      return recipients ? "cut" : "not_encrypted";
    at = packet.body + packet.length;
  }
  return "cut";
}

/** Tells which of the user's keys, current first, a message needs by opening its session key only; recipients are hidden, so names cannot tell. */
export async function readMailKeyUse<Key, Message>(
  start: Uint8Array,
  keys: readonly Key[],
  provider: {
    readMessage(input: { binaryMessage: Uint8Array }): Promise<Message>;
    decryptSessionKeys(input: {
      message: Message;
      decryptionKeys: Key[];
    }): Promise<unknown>;
  },
): Promise<MailStartUse> {
  const recipients = recipientsOf(start);
  if (typeof recipients === "string") return recipients;
  for (const [index, key] of keys.entries()) {
    const opened = await provider
      .readMessage({ binaryMessage: recipients })
      .then((message) =>
        provider.decryptSessionKeys({ message, decryptionKeys: [key] }),
      )
      .then(
        () => true,
        () => false,
      );
    if (opened) return index === 0 ? "current" : "older";
  }
  return "unknown";
}
