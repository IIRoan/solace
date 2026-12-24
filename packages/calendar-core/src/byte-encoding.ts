export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + chunkSize),
    );
  }

  return btoa(binary);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

let platformBase64Decoder: ((base64: string) => ArrayBuffer) | null = null;

/** Hermes decodes base64 one character at a time, so native apps hand in a native decoder for megabytes of ciphertext. */
export function setBase64Decoder(decode: ((base64: string) => ArrayBuffer) | null): void {
  platformBase64Decoder = decode;
}

/** Padded standard base64 through the runtime's own `atob`, so malformed input fails the same way on every platform. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function paddedBase64(value: string): string {
  return value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
}

export function base64UrlToArrayBuffer(value: string): ArrayBuffer {
  const padded = paddedBase64(value);
  return platformBase64Decoder
    ? platformBase64Decoder(padded)
    : base64ToBytes(padded).buffer;
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  // Native decoders may accept malformed input that atob rejects.
  if (platformBase64Decoder && value.length % 4 !== 1 && !/[^A-Za-z0-9_-]/.test(value)) {
    return new Uint8Array(platformBase64Decoder(paddedBase64(value)));
  }
  return base64ToBytes(paddedBase64(value));
}
