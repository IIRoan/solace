import { expect, it, jest } from "@jest/globals";
import type { JmapSession } from "@workspace/calendar-core";
import type { JmapFetcher } from "../jmap-mail-client";

const session: JmapSession = {
  apiUrl: "https://mail.example.com/jmap/",
  downloadUrl:
    "https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}",
  accounts: { n: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "n" },
};

export function jmapDownloadContract(
  create: (fetcher: JmapFetcher) => {
    getBlobAsText(session: JmapSession, id: string): Promise<string>;
    downloadBlob(
      session: JmapSession,
      id: string,
      name: string,
      type: string,
    ): Promise<Blob | Uint8Array>;
  },
  signOut: () => void,
) {
  it.each(["attachment", "encrypted MIME"])(
    "resumes %s through the authorized client",
    async (kind) => {
      const response = (text: string, start: number) =>
        new Response(text, {
          status: 206,
          headers: { ETag: '"stable"', "Content-Range": `bytes ${start}-5/6` },
        });
      const fetcher = jest
        .fn<JmapFetcher>()
        .mockResolvedValueOnce(response("abc", 0))
        .mockResolvedValueOnce(response("def", 3));
      const client = create(fetcher);
      if (kind === "encrypted MIME") {
        expect(await client.getBlobAsText(session, "blob")).toBe("abcdef");
      } else {
        const bytes = await client.downloadBlob(
          session,
          "blob",
          "file",
          "text/plain",
        );
        expect(
          bytes instanceof Uint8Array
            ? new TextDecoder().decode(bytes)
            : await bytes.text(),
        ).toBe("abcdef");
      }
      expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({
        Range: "bytes=3-5",
        "If-Range": '"stable"',
        Authorization: "Bearer example",
      });
    },
  );
  it("discards a late response from a closed session", async () => {
    const client = create(async () => {
      signOut();
      return new Response("late");
    });
    await expect(client.getBlobAsText(session, "blob")).rejects.toThrow(
      "cancelled",
    );
  });
}
