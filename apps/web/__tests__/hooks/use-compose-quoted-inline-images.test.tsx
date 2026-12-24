/** @jest-environment jsdom */
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { useComposeQuotedInlineImages } from "@/hooks/use-compose-quoted-inline-images";
import { getComposeInlineImages, resetComposeInlineImages } from "@/lib/mail/compose-inline-images";
import { INLINE_IMAGE_PLACEHOLDER } from "@workspace/calendar-core";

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

describe("pictures a quote cannot show", () => {
  const waiting = (cid: string) => `<img src="${INLINE_IMAGE_PLACEHOLDER}" data-cid="${cid}">`;
  const own = '<img src="data:image/png;base64,iVBO" data-cid="own@solace">';
  const loaded = '<img src="data:image/png;base64,AA==" data-cid="a">';
  const page = document.createElement("div");
  const body = () => page.querySelector("output")?.dataset.html;

  function Reply({ attachments, downloadBlob }: { attachments: typeof quotedAttachments; downloadBlob: () => Promise<Blob> }) {
    const [html, setHtmlBody] = useState(`${own}<p>Hi</p>${waiting("a")}${waiting("missing")}`);
    const [activeMailbox] = useState({
      session: { apiUrl: "http://localhost", accounts: {}, primaryAccounts: {} },
      client: { downloadBlob },
    });
    useComposeQuotedInlineImages({ enabled: true, quotedAttachments: attachments, activeMailbox, setHtmlBody });
    return <output data-html={html} />;
  }

  afterEach(resetComposeInlineImages);

  it.each([
    ["has no files", []],
    ["has only files that are no picture", [{ cid: "missing", blobId: "h", type: "application/octet-stream", disposition: "inline" }]],
  ])("drops them at once when the mail %s, so the reply can be sent", async (_name, attachments) => {
    const root = createRoot(page);
    await act(async () => root.render(<Reply attachments={attachments} downloadBlob={async () => new Blob()} />));
    expect(body()).toBe(`${own}<p>Hi</p>`);
    await act(async () => root.unmount());
  });

  it("keeps them while another picture still loads and drops them after", async () => {
    const root = createRoot(page);
    let release = () => {};
    const download = new Promise<Blob>((resolve) => {
      release = () => resolve(Object.assign(new Blob(), { arrayBuffer: async () => new ArrayBuffer(1) }));
    });
    const attachments = [{ cid: "a", blobId: "a", type: "image/png", disposition: "" }];
    await act(async () => root.render(<Reply attachments={attachments} downloadBlob={() => download} />));
    expect(body()).toBe(`${own}<p>Hi</p>${waiting("a")}${waiting("missing")}`);
    await act(async () => release());
    expect(body()).toBe(`${own}<p>Hi</p>${loaded}`);
    await act(async () => root.unmount());
  });
});
