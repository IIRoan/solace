/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";
import { useComposeQuotedInlineImages } from "@/hooks/use-compose-quoted-inline-images";
import { getComposeInlineImages, resetComposeInlineImages } from "@/lib/mail/compose-inline-images";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@/lib/mail/compose-inline-images", () => ({
  ...jest.requireActual<typeof import("@/lib/mail/compose-inline-images")>("@/lib/mail/compose-inline-images"),
  readBlobAsDataUrl: async () => "data:image/png;base64,AA==",
}));

const quotedAttachments = ["a", "b", "c", "d"].map((cid) => ({
  cid, blobId: cid, type: "image/png", disposition: "inline",
}));

function Quote({ downloadBlob }: { downloadBlob: () => Promise<Blob> }) {
  useComposeQuotedInlineImages({
    enabled: true,
    quotedAttachments,
    activeMailbox: {
      session: { apiUrl: "http://localhost", accounts: {}, primaryAccounts: {} },
      client: { downloadBlob },
    },
    setHtmlBody: () => {},
  });
  return null;
}

it("overlaps quoted image downloads and registers them in message order", async () => {
  const root = createRoot(document.createElement("div"));
  const blob = Object.assign(new Blob(), { arrayBuffer: async () => new ArrayBuffer(1) });
  let release = () => {};
  const first = new Promise<Blob>((resolve) => { release = () => resolve(blob); });
  const downloadBlob = jest.fn<() => Promise<Blob>>().mockResolvedValue(blob).mockReturnValueOnce(first);
  try {
    await act(async () => root.render(<Quote downloadBlob={downloadBlob} />));
    expect(downloadBlob).toHaveBeenCalledTimes(4);
    expect(getComposeInlineImages()).toHaveLength(0);
    await act(async () => release());
    expect(getComposeInlineImages().map((entry) => entry.cid)).toEqual(["a", "b", "c", "d"]);
  } finally {
    await act(async () => root.unmount());
    resetComposeInlineImages();
  }
});
