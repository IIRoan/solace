/** @jest-environment jsdom */

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MailReaderAnalysis } from "@workspace/mail-reader/protocol";
import { useMailReaderAppearance } from "./use-mail-reader-appearance";

const DESIGNED: MailReaderAnalysis = {
  hasRemoteContent: false,
  trackers: { count: 0, hosts: [] },
  hasQuote: false,
  designed: true,
  renderedDark: false,
};

describe("useMailReaderAppearance", () => {
  let root: Root;
  let current: ReturnType<typeof useMailReaderAppearance> | null = null;

  function Harness({ messageId }: { messageId: string }) {
    const appearance = useMailReaderAppearance(messageId, true, "auto");
    useEffect(() => {
      current = appearance;
    });
    return null;
  }

  const render = (messageId: string) => act(() => root.render(<Harness messageId={messageId} />));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => act(() => root.unmount()));

  it("trusts the reader's analysis and keeps a flip to the message it was made on", async () => {
    await render("m1");
    expect(current?.renderedDark).toBe(true);
    await act(() => current?.onAnalysis(DESIGNED));
    expect(current?.renderedDark).toBe(false);
    await act(() => current?.toggle());
    expect(current?.flipped).toBe(true);
    await render("m2");
    expect(current?.flipped).toBe(false);
    expect(current?.analysis).toBeNull();
    expect(current?.renderedDark).toBe(true);
  });
});
