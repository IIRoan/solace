/** @jest-environment jsdom */

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useQuotedText } from "./use-quoted-text";

const REPLY = '<p>Fine by me</p><div class="gmail_quote">On Mon, Mara wrote:<blockquote>Old</blockquote></div>';
const TEXT_REPLY = "Fine by me\n\nOn Mon, 1 Dec 2026 at 10:00, Mara wrote:\n> Old";

describe("useQuotedText", () => {
  let root: Root;
  let current: ReturnType<typeof useQuotedText> | null = null;

  function Harness({ messageId, html, text, htmlHasQuote = false }: { messageId: string; html?: string; text?: string; htmlHasQuote?: boolean }) {
    const quoted = useQuotedText(messageId, html, text, htmlHasQuote);
    useEffect(() => {
      current = quoted;
    });
    return null;
  }

  const render = (props: Parameters<typeof Harness>[0]) => act(() => root.render(<Harness {...props} />));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => act(() => root.unmount()));

  it("keeps the whole HTML mail and toggles whether the reader shows its quote", () => {
    render({ messageId: "m1", html: REPLY, htmlHasQuote: true });
    expect(current).toMatchObject({ html: REPLY, hasQuote: true, shown: false });

    act(() => current?.toggle());
    expect(current).toMatchObject({ html: REPLY, hasQuote: true, shown: true });

    render({ messageId: "m2", html: REPLY, htmlHasQuote: true });
    expect(current).toMatchObject({ shown: false });
  });

  it("collapses plain text too, and offers nothing for a mail without a quote", () => {
    render({ messageId: "m1", text: TEXT_REPLY });
    expect(current).toMatchObject({ text: "Fine by me", hasQuote: true });
    act(() => current?.toggle());
    expect(current).toMatchObject({ text: TEXT_REPLY, shown: true });
    render({ messageId: "m2", html: "<p>Hello</p>", text: TEXT_REPLY });
    expect(current).toMatchObject({ html: "<p>Hello</p>", hasQuote: false });
  });
});
