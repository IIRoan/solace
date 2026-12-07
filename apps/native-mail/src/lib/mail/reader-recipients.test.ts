import {
  formatAttachmentCount,
  formatFileCount,
  readerAttachmentIcon,
  replyTargetName,
} from "./reader-recipients";

const ME = { email: "me@solace.test", name: "Me" };
const ANN = { email: "ann@example.com", name: "Ann Peer" };

describe("readerAttachmentIcon", () => {
  it("maps preview kinds to Feather icons", () => {
    expect(readerAttachmentIcon("image")).toBe("image");
    expect(readerAttachmentIcon("pdf")).toBe("file-text");
    expect(readerAttachmentIcon("text")).toBe("file-text");
    expect(readerAttachmentIcon(null)).toBe("file");
  });
});

describe("formatAttachmentCount", () => {
  it("pluralizes", () => {
    expect(formatAttachmentCount(1)).toBe("1 Attachment");
    expect(formatAttachmentCount(2)).toBe("2 Attachments");
  });
});

describe("formatFileCount", () => {
  it("pluralizes", () => {
    expect(formatFileCount(1)).toBe("1 file");
    expect(formatFileCount(3)).toBe("3 files");
  });
});

describe("replyTargetName", () => {
  const input = { fromEmail: ME.email, identities: [ME] };

  it("names the sender of a received message", () => {
    expect(replyTargetName({ id: "a", from: [ANN], to: [ME] }, input)).toBe(
      "Ann Peer",
    );
  });

  it("shows the address when the sender has no name", () => {
    expect(
      replyTargetName(
        { id: "a", from: [{ email: "Ann@Example.com" }], to: [ME] },
        input,
      ),
    ).toBe("ann@example.com");
  });

  it("follows Reply-To instead of showing the sender's name", () => {
    expect(
      replyTargetName(
        {
          id: "a",
          from: [ANN],
          replyTo: [{ email: "desk@example.com" }],
          to: [ME],
        },
        input,
      ),
    ).toBe("desk@example.com");
  });

  it("names the recipient of the user's own message", () => {
    expect(replyTargetName({ id: "a", from: [ME], to: [ANN] }, input)).toBe(
      "Ann Peer",
    );
  });

  it("is null when the user wrote only to themselves", () => {
    expect(
      replyTargetName({ id: "a", from: [ME], to: [ME] }, input),
    ).toBeNull();
  });
});
