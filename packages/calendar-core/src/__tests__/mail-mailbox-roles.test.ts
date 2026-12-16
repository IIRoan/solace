import { describe, expect, it } from "@jest/globals";
import { canArchiveFromMailboxRole } from "../mail-mailbox-roles";

describe("canArchiveFromMailboxRole", () => {
  it("offers Archive from the inbox, sent mail and custom folders", () => {
    expect(canArchiveFromMailboxRole("inbox")).toBe(true);
    expect(canArchiveFromMailboxRole("sent")).toBe(true);
    expect(canArchiveFromMailboxRole(null)).toBe(true);
  });

  it("does not offer it in Archive, Spam or Trash, whatever the role's case", () => {
    for (const role of ["archive", "Archive", "junk", "spam", "trash", "TRASH"]) {
      expect(canArchiveFromMailboxRole(role)).toBe(false);
    }
  });
});
