import { describe, expect, it } from "@jest/globals";
import { mailFileName } from "../mail-file-name";

describe("mailFileName", () => {
  it.each([
    ["a right-to-left override", "report\u202efdp.exe", "reportfdp.exe"],
    ["isolates and embeddings", "a\u2066b\u2069\u202ac\u202c.pdf", "abc.pdf"],
    ["direction marks", "invoice\u200e\u200f\u061c.pdf", "invoice.pdf"],
    ["zero-width characters", "in\u200bvo\u2060ice\ufeff.pdf", "invoice.pdf"],
    ["control characters", "a\u0000b\u001b[31m\u009f.txt", "ab[31m.txt"],
    ["line breaks", "invoice.pdf\r\n\u2028.exe", "invoice.pdf .exe"],
    ["padding that pushes the extension out of view", `invoice.pdf${" ".repeat(80)}.exe`, "invoice.pdf .exe"],
    ["braille blanks used as padding", `invoice.pdf${"\u2800".repeat(80)}.exe`, "invoice.pdf .exe"],
    ["hidden tag characters", "a\u{E0061}\u{E0062}.pdf", "a.pdf"],
    ["path separators", "../../etc\\passwd", ".._.._etc_passwd"],
  ])("cleans %s", (_name, name, expected) => {
    expect(mailFileName(name, "application/octet-stream")).toBe(expected);
  });

  it.each([
    ["joiners", "invoice.pdf" + " \u200c".repeat(30) + ".exe"],
    ["variation selectors", "invoice.pdf" + " \ufe0f\u200d\u2060\ufe00".repeat(30) + ".exe"],
    ["blank braille and joiners", "invoice.pdf" + "\u2800\u200d".repeat(30) + ".exe"],
  ])("collapses padding made of %s", (_name, padded) => {
    expect(mailFileName(padded, "application/octet-stream")).toBe("invoice.pdf .exe");
  });

  it.each([
    "تقرير ٢٠٢٦.pdf",
    "می\u200cخواهم.docx",
    "דוח שנתי.pdf",
    "報告\u3000書.pdf",
    "葛\u{E0100}城.txt",
    "क्\u200dष.txt",
    "family 👨\u200d👩\u200d👧 ❤\ufe0f.jpg",
    "flag 🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}.png",
    "naïve ;file (1) #2.pdf",
    ".env.example",
  ])("keeps %s", (name) => {
    expect(mailFileName(name, "application/octet-stream")).toBe(name);
  });

  it.each([
    [null, "image/jpeg", "image.jpg"],
    [undefined, "IMAGE/PNG", "image.png"],
    ["\u202e", "image/svg+xml", "image.svg"],
    ["  ", "application/pdf", "document.pdf"],
    ["..", "message/rfc822", "message.eml"],
    [null, "image/vnd.microsoft.icon", "image"],
    [null, "text/calendar", null],
    [null, null, null],
  ])("names %j of type %s as %j", (name, type, expected) => {
    expect(mailFileName(name, type)).toBe(expected);
  });
});
