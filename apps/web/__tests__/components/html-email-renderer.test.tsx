/** @jest-environment jsdom */

import React, { act } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server.node";
import type { MailLink } from "@/lib/mail/mail-link-handoff";

const mockRegisterMailLinks = jest.fn<(links: ReadonlyArray<MailLink & { id: string }>) => void>();

jest.mock("@/lib/mail/mail-link-handoff", () => ({
  ...jest.requireActual<typeof import("@/lib/mail/mail-link-handoff")>("@/lib/mail/mail-link-handoff"),
  // A copy, because the hook keeps filling the same array after it registers it.
  registerMailLinks: (links: ReadonlyArray<MailLink & { id: string }>) => mockRegisterMailLinks([...links]),
}));

import { HtmlEmailRenderer } from "@/components/mail/message-reader/html-email-renderer";
import { useMailReaderDocument } from "@/components/mail/message-reader/use-mail-reader-document";

function Reader({
  html,
  blockRemoteImages,
  confirmExternalLinks = false,
  appIsDark = false,
  quotesShown = false,
}: {
  html: string;
  blockRemoteImages: boolean;
  confirmExternalLinks?: boolean;
  appIsDark?: boolean;
  quotesShown?: boolean;
}) {
  const prepared = useMailReaderDocument(
    { html, appIsDark, emailAppearance: "auto", flipped: false, blockRemoteImages, blockTrackingPixels: true },
    confirmExternalLinks,
  );
  return <HtmlEmailRenderer prepared={prepared} quotesShown={quotesShown} onClick={jest.fn()} />;
}

function renderFrame(html: string, blockRemoteImages: boolean, confirmExternalLinks = false) {
  const markup = renderToStaticMarkup(
    <Reader html={html} blockRemoteImages={blockRemoteImages} confirmExternalLinks={confirmExternalLinks} />,
  );
  const frame = new DOMParser()
    .parseFromString(markup, "text/html")
    .querySelector("iframe");
  if (!frame) throw new Error("iframe not rendered");
  return frame;
}

describe("HtmlEmailRenderer", () => {
  it("sandboxes the same-origin frame without scripts, forms or navigation", () => {
    const frame = renderFrame("<p>Hi</p>", true);
    const sandbox = frame.getAttribute("sandbox")?.split(/\s+/) ?? [];

    expect(sandbox).toEqual(["allow-same-origin", "allow-popups", "allow-popups-to-escape-sandbox"]);
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("renders sanitized mail with an always-on CSP", () => {
    const frame = renderFrame(
      '<p onclick="alert(1)">Hi</p><script>alert(2)</script><img src="https://t.example/p.png"><a href="https://example.com">x</a>',
      true,
    );
    const srcDoc = frame.getAttribute("srcdoc") ?? "";

    expect(srcDoc).toContain("script-src 'none'");
    expect(srcDoc).toContain("img-src data: blob:;");
    expect(srcDoc).not.toMatch(/onclick|<script|t\.example/);
    expect(srcDoc).toContain('aria-label="Image blocked"');
    expect(srcDoc).toContain('href="https://example.com"');
    expect(srcDoc).toContain('rel="noopener noreferrer"');
  });

  it("allows remote images in the frame CSP once the user opts in", () => {
    const frame = renderFrame('<img src="https://example.com/banner.png">', false);
    const srcDoc = frame.getAttribute("srcdoc") ?? "";

    expect(srcDoc).toContain("img-src data: blob: https: http:");
    expect(srcDoc).toContain("https://example.com/banner.png");
  });

  it("hands mailto links to the opaque link page instead of the OS", () => {
    const frame = renderFrame('<a href="mailto:a@example.org?subject=Hi">Write</a><a href="mailto:b@example.org">B</a>', true);
    const srcDoc = frame.getAttribute("srcdoc") ?? "";

    expect(srcDoc).not.toContain('href="mailto:');
    const ids = [...srcDoc.matchAll(/href="http:\/\/localhost\/mail\/link#([0-9a-f-]{36})\.(\d+)"/g)];
    expect(ids.map((match) => match[2])).toEqual(["0", "1"]);
    expect(ids[0]?.[1]).toBe(ids[1]?.[1]);
  });

  it("hands every web link to the link check while confirmation is on", () => {
    const srcDoc = renderFrame('<a href="https://example.com/a?utm_source=x&amp;id=1">Example</a>', true, true).getAttribute("srcdoc") ?? "";

    expect(srcDoc).toMatch(/href="http:\/\/localhost\/mail\/link#[0-9a-f-]{36}\.0"/);
    expect(srcDoc).toContain('title="https://example.com/a?id=1"');
  });

  it("hands off only warned web links while confirmation is off", () => {
    const srcDoc = renderFrame(
      '<a href="https://example.com/">Example</a><a href="https://evil.test/">bank.example</a><a href="https://xn--pple-43d.com/">Apple</a>',
      true,
    ).getAttribute("srcdoc") ?? "";

    expect(srcDoc).toContain('href="https://example.com/"');
    expect(srcDoc).not.toContain('href="https://evil.test/"');
    expect(srcDoc).not.toContain('href="https://xn--pple-43d.com/"');
    expect(srcDoc.match(/\/mail\/link#/g)).toHaveLength(2);
  });

  it("registers every link the frame shows, across display changes, and never reuses an id for another link", () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockRegisterMailLinks.mockClear();
    const container = document.createElement("div");
    const root = createRoot(container);
    const registrations = () => mockRegisterMailLinks.mock.calls.flatMap(([links]) => links.map(({ id, href }) => [id, href] as const));
    const expectShownLinksRegistered = (hrefs: string[]) => {
      const registered = new Map(registrations());
      const shown = [...(container.querySelector("iframe")?.getAttribute("srcdoc") ?? "").matchAll(/\/mail\/link#([0-9a-f.-]+)"/g)];
      expect(shown.map((match) => registered.get(match[1] ?? ""))).toEqual(hrefs);
    };
    const render = (html: string, appIsDark = false, blockRemoteImages = true) =>
      act(() => root.render(<Reader html={html} appIsDark={appIsDark} blockRemoteImages={blockRemoteImages} />));
    const mail = '<p>Write a@example.org or <a href="mailto:b@example.org">B</a></p>';
    const both = ["mailto:a@example.org", "mailto:b@example.org"];

    render(mail);
    expectShownLinksRegistered(both);
    render(mail, true);
    expectShownLinksRegistered(both);
    render(mail, true, false);
    expectShownLinksRegistered(both);
    render('<a href="mailto:c@example.org">C</a>');
    expectShownLinksRegistered(["mailto:c@example.org"]);
    act(() => root.unmount());

    const hrefsById = new Map<string, Set<string>>();
    for (const [id, href] of registrations()) hrefsById.set(id, (hrefsById.get(id) ?? new Set()).add(href));
    expect([...hrefsById.values()].every((hrefs) => hrefs.size === 1)).toBe(true);
  });

  it("keeps quoted history in the frame and hides it until the reader shows it", () => {
    const srcDoc = renderFrame(
      '<p>Thanks!</p><div class="gmail_quote"><div class="gmail_attr">On Mon, Ada wrote:</div><blockquote>Earlier</blockquote></div>',
      true,
    ).getAttribute("srcdoc") ?? "";

    expect(srcDoc).toContain('data-solace-quotes="hidden"');
    expect(srcDoc).toContain("data-solace-quote");
    expect(srcDoc).toContain("Earlier");
  });
});
