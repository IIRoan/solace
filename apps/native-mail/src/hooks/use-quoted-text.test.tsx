/** @jest-environment jsdom */

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useQuotedText } from "./use-quoted-text";

const REPLY = '<p>Fine by me</p><div class="gmail_quote">On Mon, Mara wrote:<blockquote>Old</blockquote></div>';
const TEXT_REPLY = "Fine by me\n\nOn Mon, 1 Dec 2026 at 10:00, Mara wrote:\n> Old";

describe("useQuotedText", () => {
  let root: Root;
  let current: ReturnType<typeof useQuotedText> | null = null;

  function Harness({ messageId, html, text }: { messageId: string; html?: string; text?: string }) {
    const quoted = useQuotedText(messageId, html, text);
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

  it("collapses the quoted mail until it is asked for", () => {
    render({ messageId: "m1", html: REPLY });
    expect(current).toMatchObject({ html: "<p>Fine by me</p>", hasQuote: true, shown: false });

    act(() => current?.toggle());
    expect(current).toMatchObject({ html: REPLY, hasQuote: true, shown: true });

    act(() => current?.toggle());
    expect(current).toMatchObject({ html: "<p>Fine by me</p>", shown: false });
  });

  it("collapses again on the next mail", () => {
    render({ messageId: "m1", html: REPLY });
    act(() => current?.toggle());
    render({ messageId: "m2", html: REPLY });
    expect(current).toMatchObject({ html: "<p>Fine by me</p>", shown: false });
  });

  it("collapses plain text too, and offers nothing for a mail without a quote", () => {
    render({ messageId: "m1", text: TEXT_REPLY });
    expect(current).toMatchObject({ text: "Fine by me", hasQuote: true });
    render({ messageId: "m2", html: "<p>Hello</p>", text: TEXT_REPLY });
    expect(current).toMatchObject({ html: "<p>Hello</p>", hasQuote: false });
  });
});
