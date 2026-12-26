import { describe, expect, it } from "@jest/globals";
import { sniffAttachmentPreviewType } from "../mail-attachment-preview";

const bytes = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));

describe("sniffAttachmentPreviewType", () => {
  it.each([
    ["\x89PNG\r\n\x1a\n", "image/png"],
    ["\xff\xd8\xff\xe0", "image/jpeg"],
    ["GIF89a", "image/gif"],
    ["RIFF\0\0\0\0WEBP", "image/webp"],
    ["\0\0\0\x20ftypavif", "image/avif"],
    ["\0\0\0\x20ftypmif1\0\0\0\0mif1avif", "image/avif"],
    ["BM\0\0", "image/bmp"],
  ])("reads a picture's type from its bytes", (start, type) => {
    expect(sniffAttachmentPreviewType("image", bytes(start))).toBe(type);
    expect(sniffAttachmentPreviewType("pdf", bytes(start))).toBeNull();
  });

  it("accepts a PDF only as a PDF and no other file as either", () => {
    expect(sniffAttachmentPreviewType("pdf", bytes("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffAttachmentPreviewType("pdf", bytes(`${" ".repeat(1019)}%PDF-1.7`))).toBe("application/pdf");
    expect(sniffAttachmentPreviewType("pdf", bytes(`${" ".repeat(1020)}%PDF-1.7`))).toBeNull();
    expect(sniffAttachmentPreviewType("image", bytes("\0\0\0\x18ftypmif1\0\0\0\0mif1heic"))).toBeNull();
    for (const text of ["%PDF-1.7", "<svg xmlns='http://www.w3.org/2000/svg'/>", "<!doctype html>", ""]) {
      expect(sniffAttachmentPreviewType("image", bytes(text))).toBeNull();
    }
    expect(sniffAttachmentPreviewType("pdf", bytes("<!doctype html>"))).toBeNull();
  });
});
