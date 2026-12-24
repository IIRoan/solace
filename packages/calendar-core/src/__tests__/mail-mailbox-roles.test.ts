import { describe, expect, it } from "@jest/globals";
import { canArchiveFromMailboxRole, getPrimaryMailboxId, isInSpam, isUnwantedMail } from "../mail-mailbox-roles";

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

it("finds a message in Spam whichever of its folders comes first", () => {
  const boxes = [{ id: "a", role: "inbox" }, { id: "c", role: "Junk" }];
  expect(isInSpam({ mailboxIds: { a: true, c: true } }, boxes)).toBe(true);
  expect(isInSpam({ mailboxIds: { a: true } }, boxes)).toBe(false);
});

describe("isUnwantedMail", () => {
  const boxes = ["inbox", "junk", "trash"].map((role) => ({ id: role, role }));
  const inFolder = (id: string, junk: boolean) => ({ mailboxIds: { [id]: true }, keywords: junk ? { $junk: true } : {} });

  it("covers mail in Spam and spam thrown away from there", () => {
    expect(isUnwantedMail(inFolder("junk", false), boxes)).toBe(true);
    expect(isUnwantedMail(inFolder("trash", true), boxes)).toBe(true);
    expect(isUnwantedMail(inFolder("trash", false), boxes)).toBe(false);
  });

  it("lets go of mail its owner moved out, whose keyword stays behind", () => {
    expect(isUnwantedMail(inFolder("inbox", true), boxes)).toBe(false);
  });

  it("goes by the keyword while the folders are unknown", () => {
    expect(isUnwantedMail(inFolder("inbox", true), [])).toBe(true);
    expect(isUnwantedMail(inFolder("inbox", false), [])).toBe(false);
  });
});

it("never substitutes another mailbox for a missing send destination", () => {
  const boxes = [{ id: "inbox-1", role: "inbox" }];
  expect(getPrimaryMailboxId(boxes, "drafts")).toBeNull();
  expect(getPrimaryMailboxId(boxes, "sent")).toBeNull();
});
