import { MAX_TEXT_PREVIEW_BYTES, mailTextPreview } from "../mail-attachment-preview";

describe("mailTextPreview", () => {
  it("shows a file that fits whole", () => {
    const text = "a".repeat(200_000);
    expect(mailTextPreview(text)).toBe(text);
  });

  it.each(["a", "é", "€", "😀"])("cuts a longer file of %s, also when only its first bytes were read", (character) => {
    const bytes = new TextEncoder().encode(character.repeat(300_000)).slice(0, MAX_TEXT_PREVIEW_BYTES);
    const [shown, notice] = mailTextPreview(new TextDecoder().decode(bytes)).split("\n\n");
    expect(shown).toBe(character.repeat(200_000 / character.length));
    expect(notice).toContain("Save the file to read the rest");
  });
});
