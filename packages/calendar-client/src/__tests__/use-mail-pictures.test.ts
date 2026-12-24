import { expect, it, jest } from "@jest/globals";
import { listCidPictures } from "@workspace/calendar-core";
import { loadMailPictures } from "../use-mail-pictures";

const gif = new TextEncoder().encode("GIF89a");
const message = {
  id: "m",
  htmlBody: [{ partId: "1", type: "text/html" }],
  bodyValues: { 1: { value: '<img src="cid:a"><img src="cid:b">' } },
  attachments: [{ blobId: "a", cid: "a", type: "image/gif" }, { blobId: "b", cid: "b", type: "image/gif" }],
};

it("shows the pictures that loaded and lists the one that did not", async () => {
  const download = jest.fn(async ({ blobId }: { blobId: string }) => {
    if (blobId === "b") throw new Error("gone");
    return gif;
  });
  await expect(loadMailPictures(message, listCidPictures(message), download)).resolves.toEqual({
    html: '<img src="data:image/gif;base64,R0lGODlh"><img src="cid:b">',
    attachments: [{ ...message.attachments[0], shownInline: true }, message.attachments[1]],
  });
  await expect(loadMailPictures(message, listCidPictures(message), () => Promise.reject(new Error("offline")))).rejects.toThrow("No picture");
});
