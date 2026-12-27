import type { PendingComposeAttachment } from "./compose-attachments";
import { attachForwardedFiles, listForwardedFiles } from "./forwarded-files";
import type { MailRuntime } from "./mail-runtime";
import type { JmapAttachment, JmapEmailMessage } from "./types";

const mockDecrypt = jest.fn();
const mockWrite = jest.fn();
const mockRelease = jest.fn(async (_cached: { uri: string }) => undefined);
jest.mock("./mail-sender-key", () => ({ decryptEncryptedMessage: (...args: unknown[]) => mockDecrypt(...args) }));
jest.mock("./mail-crypto", () => ({}));
jest.mock("./attachment-cache", () => ({
  writeAttachmentToCache: (input: unknown) => mockWrite(input),
  releaseCachedAttachment: (cached: { uri: string }) => mockRelease(cached),
}));
jest.mock("./strip-image-metadata", () => ({
  stripPickedImageMetadata: async (_uri: string, file: { type: string }) =>
    file.type.startsWith("image/") ? { ...file, bytes: new Uint8Array([9]) } : file,
}));
jest.mock("expo-file-system", () => ({ File: class { async bytes() { return new Uint8Array([1, 2, 3, 4]); } } }));

const runtime = {} as MailRuntime;
const pdf = { blobId: "pdf", name: "route.pdf", type: "application/pdf", size: 4 };
const names = (files: JmapAttachment[]) => files.map(({ name }) => name);

beforeEach(() => jest.clearAllMocks());

it("lists a plain mail's files, without the pictures its text shows", async () => {
  const message = {
    id: "m1", htmlBody: [{ partId: "h", type: "text/html" }], bodyValues: { h: { value: '<p>Hi</p><img src="cid:logo">' } },
    attachments: [pdf, { blobId: "logo", cid: "logo", name: "logo.png", type: "image/png", disposition: "inline" }],
  } as unknown as JmapEmailMessage;
  await expect(listForwardedFiles(runtime, message, undefined).then(names)).resolves.toEqual(["route.pdf"]);
  expect(mockDecrypt).not.toHaveBeenCalled();
});

it("lists an encrypted mail's files from its content, opened again when this device kept only a preview", async () => {
  const message = {
    id: "m2", bodyStructure: { type: "multipart/encrypted", subParts: [{ type: "application/pgp-encrypted" }, { type: "application/octet-stream", blobId: "sealed" }] },
    attachments: [{ blobId: "sealed", name: "encrypted.asc", type: "application/octet-stream" }],
  } as unknown as JmapEmailMessage;
  const opened = { plaintext: "Hi", attachments: [{ name: "plan.pdf", content: new Uint8Array([1]) }, { name: "invite.ics", unlisted: true, content: "BEGIN" }] };
  mockDecrypt.mockResolvedValue(opened);
  await expect(listForwardedFiles(runtime, message, opened as never).then(names)).resolves.toEqual(["plan.pdf"]);
  expect(mockDecrypt).not.toHaveBeenCalled();
  await expect(listForwardedFiles(runtime, message, { plaintext: "Hi", offlinePreviewOnly: true } as never).then(names)).resolves.toEqual(["plan.pdf"]);
});

it("attaches every file it can, names the one that failed and keeps no readable copy", async () => {
  mockWrite.mockImplementation(async ({ attachment }: { attachment: JmapAttachment }) => {
    if (attachment.name === "map.png") throw new Error("You are offline.");
    return { uri: `file:///cache/${attachment.name}`, fileName: attachment.name, mimeType: attachment.type };
  });
  const attached: PendingComposeAttachment[] = [];
  const errors: string[] = [];
  await attachForwardedFiles(
    [pdf, { blobId: "map", name: "map.png", type: "image/png" }, { blobId: "photo", name: "photo.jpg", type: "image/jpeg" }, { blobId: "film", name: "film.mov", size: 4096 }],
    { runtime, messageId: "m1", maxBytes: 1024, reportStripNotice: () => undefined, signal: new AbortController().signal, onAttach: (file) => attached.push(file), onError: (error) => errors.push(error) },
  );
  expect(attached.map(({ name, size }) => [name, size])).toEqual([["route.pdf", 4], ["photo.jpg", 1]]);
  expect(errors).toEqual(['Could not attach "map.png". You are offline.', expect.stringContaining('"film.mov" exceeds')]);
  expect(mockRelease.mock.calls.map(([{ uri }]) => uri)).toEqual(["file:///cache/route.pdf", "file:///cache/photo.jpg"]);
});
