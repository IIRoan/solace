import { describe, expect, it } from "@jest/globals";
import { listInviteLink, listKeyPayload, listShareStatus, listWriteShare, parseListInvite, parseListKeyPayload } from "../lists-share";

const INVITE_ID = "0123456789abcdef0123456789abcdef";
const SECRET = new Uint8Array(32).map((_, index) => index);

describe("list invites", () => {
  it("reads the link, its fragment or the bare code", () => {
    const link = listInviteLink("https://solace.test", INVITE_ID, SECRET);
    const fragment = link.slice(link.indexOf("#") + 1);
    for (const text of [link, ` ${link} `, `#${fragment}`, fragment, fragment.slice("join=".length)]) {
      expect(parseListInvite(text)).toEqual({ inviteId: INVITE_ID, secret: SECRET });
    }
  });

  it("refuses links without a whole invite", () => {
    const link = listInviteLink("https://solace.test", INVITE_ID, SECRET);
    for (const text of ["", "https://solace.test/lists", link.slice(0, -1), `${link}A`, link.replace(INVITE_ID, "X".repeat(32))]) {
      expect(parseListInvite(text)).toBeNull();
    }
  });

  it("round-trips a list key and refuses anything else", () => {
    expect(parseListKeyPayload(listKeyPayload(SECRET))).toEqual(SECRET);
    expect(parseListKeyPayload({ key: "short" })).toBeNull();
    expect(parseListKeyPayload(null)).toBeNull();
  });

  it("writes into a shared list only while it is open and not ended", () => {
    const share = { id: INVITE_ID, ended: false, members: [], key: SECRET, sections: null, encryptedSettings: null, inviteLink: null };
    expect(listWriteShare(share)).toEqual({ id: INVITE_ID, key: SECRET });
    expect(listWriteShare({ ...share, ended: true })).toBeNull();
    expect(listWriteShare({ ...share, key: null })).toBeNull();
    expect(listWriteShare(null)).toBeNull();
  });

  it("names the sharing line by who joined, else whether a link is out", () => {
    const share = { id: INVITE_ID, ended: false, members: [{ email: "a@solace.test", name: "", you: true }], key: SECRET, sections: null, encryptedSettings: null, inviteLink: null };
    expect(listShareStatus(null).title).toBe("Not shared");
    expect(listShareStatus(share).title).toBe("No one has joined yet");
    const joined = { ...share, members: [...share.members, { email: "b@solace.test", name: "Sam", you: false }] };
    expect(listShareStatus(joined)).toEqual({ title: "Shared with Sam", detail: "b@solace.test" });
    const unnamed = { ...share, members: [...share.members, { email: "b@solace.test", name: "", you: false }] };
    expect(listShareStatus(unnamed).title).toBe("Shared with b@solace.test");
  });
});
