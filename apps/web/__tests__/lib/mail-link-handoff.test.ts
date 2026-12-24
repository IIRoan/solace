/** @jest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  MAIL_LINK_REGISTRY_LIMIT,
  clearMailLinkHandoff,
  createMailLinkRewriter,
  mailUnsubscribeHandoffUrl,
  oneClickUnsubscribeUrl,
  registerMailLinks,
  resolveMailLink,
  splitMailLinkUrl,
  startMailLinkResponder,
  takeMailLinkClick,
  takeMailLinkFragment,
} from "@/lib/mail/mail-link-handoff";

type Listener = ((event: { data: unknown }) => void) | null;

/** Same-tab stand-in for BroadcastChannel: a post reaches every other open channel of the name. */
class MockBroadcastChannel {
  static open: MockBroadcastChannel[] = [];
  onmessage: Listener = null;
  constructor(readonly name: string) {
    MockBroadcastChannel.open.push(this);
  }
  postMessage(data: unknown) {
    for (const channel of MockBroadcastChannel.open) {
      if (channel !== this && channel.name === this.name) channel.onmessage?.({ data });
    }
  }
  close() {
    MockBroadcastChannel.open = MockBroadcastChannel.open.filter((channel) => channel !== this);
  }
}

const TOKEN = "123e4567-e89b-12d3-a456-426614174000";

describe("mail link handoff", () => {
  let stop: () => void = () => {};

  beforeEach(() => {
    Object.defineProperty(globalThis, "BroadcastChannel", { value: MockBroadcastChannel, configurable: true });
    stop = startMailLinkResponder();
  });

  afterEach(() => {
    stop();
    clearMailLinkHandoff();
    jest.useRealTimers();
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
  });

  it("rewrites mailto links to an opaque handoff URL and resolves them from the reader tab", async () => {
    const { links, rewriteLink } = createMailLinkRewriter(TOKEN, false);
    expect(rewriteLink({ href: "https://example.org/", text: "site" })).toBeNull();
    const url = rewriteLink({ href: "mailto:a@example.org?subject=Hi", text: "Write" });
    expect(url).toBe(`${window.location.origin}/mail/link#${TOKEN}.0`);
    expect(url).not.toContain("example.org");

    registerMailLinks(links);
    await expect(resolveMailLink(`${TOKEN}.0`)).resolves.toEqual({
      href: "mailto:a@example.org?subject=Hi",
      text: "Write",
    });
  });

  it("resolves a link whose text is longer than the page accepts, under its full destination", async () => {
    const href = "https://example.org/".padEnd(600, "a");
    const { links, rewriteLink } = createMailLinkRewriter(TOKEN, true);
    rewriteLink({ href, text: href });

    registerMailLinks(links);
    await expect(resolveMailLink(`${TOKEN}.0`)).resolves.toEqual({ href, text: href.slice(0, 512) });
  });

  it("hands a one-click target over by an opaque id, marked as an unsubscribe", async () => {
    const url = mailUnsubscribeHandoffUrl("https://news.example/u?t=1", "owner@solace.test");
    expect(url).toMatch(new RegExp(`^${window.location.origin}/mail/link#[0-9a-f-]{36}\\.0$`));
    expect(url).not.toContain("news.example");
    expect(url).not.toContain("owner");

    await expect(resolveMailLink(url.split("#")[1] ?? "")).resolves.toEqual({
      href: "https://news.example/u?t=1",
      text: "owner@solace.test",
      kind: "unsubscribe",
    });
  });

  it("accepts only https one-click targets", () => {
    expect(oneClickUnsubscribeUrl("https://News.example/u?t=1")).toBe("https://news.example/u?t=1");
    expect(oneClickUnsubscribeUrl("http://news.example/u")).toBeNull();
    expect(oneClickUnsubscribeUrl("javascript:alert(1)")).toBeNull();
    expect(oneClickUnsubscribeUrl("mailto:leave@news.example")).toBeNull();
    expect(oneClickUnsubscribeUrl("not a url")).toBeNull();
  });

  it("ignores answers with an unknown kind", async () => {
    jest.useFakeTimers();
    const intruder = new MockBroadcastChannel("solace:mail-link");
    const pending = resolveMailLink(`${TOKEN}.4`, 100);
    intruder.postMessage({ type: "resolved", id: `${TOKEN}.4`, href: "https://x.example/", text: "", kind: "post" });
    jest.advanceTimersByTime(100);
    await expect(pending).resolves.toBeNull();
    intruder.close();
  });

  it("answers null for unknown or malformed ids and ignores malformed messages", async () => {
    jest.useFakeTimers();
    const intruder = new MockBroadcastChannel("solace:mail-link");
    const unknown = resolveMailLink(`${TOKEN}.7`, 100);
    intruder.postMessage({ type: "resolved", id: `${TOKEN}.7`, href: "x", text: "y", extra: true });
    intruder.postMessage("resolved");
    jest.advanceTimersByTime(100);
    await expect(unknown).resolves.toBeNull();
    await expect(resolveMailLink("../../etc")).resolves.toBeNull();
    intruder.close();
  });

  describe("a click in a mail", () => {
    const click = (href: string, init: MouseEventInit = {}) => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      const body = frame.contentDocument?.body;
      if (!body) throw new Error("frame has no document");
      const anchor = body.appendChild(body.ownerDocument.createElement("a"));
      anchor.setAttribute("href", href);
      const label = anchor.appendChild(body.ownerDocument.createElement("b"));
      let link: ReturnType<typeof takeMailLinkClick> = null;
      let taken = false;
      body.addEventListener("click", (event) => {
        link = takeMailLinkClick(event);
        taken = event.defaultPrevented;
        event.preventDefault();
      });
      label.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
      frame.remove();
      return { link, taken };
    };
    const handOff = (href: string, text: string) => {
      const { links, rewriteLink } = createMailLinkRewriter(TOKEN, true);
      const url = rewriteLink({ href, text });
      registerMailLinks(links);
      return url ?? "";
    };

    it("takes over a plain click on a web link and gives its canonical address", () => {
      expect(click(handOff("https://b\u00fccher.example/a", "Books"))).toEqual({
        link: { url: "https://xn--bcher-kva.example/a", text: "Books" },
        taken: true,
      });
    });

    it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])(
      "leaves a click with %o to the browser",
      (init) => {
        expect(click(handOff("https://example.org/", "site"), init)).toEqual({ link: null, taken: false });
      },
    );

    it("leaves mailto links, links it never handed off and other addresses to the browser", () => {
      const left = { link: null, taken: false };
      expect(click(handOff("mailto:a@example.org", "Write"))).toEqual(left);
      expect(click(`${window.location.origin}/mail/link#${TOKEN}.9`)).toEqual(left);
      expect(click("https://example.org/")).toEqual(left);
    });
  });

  it("forgets every link when cleared", async () => {
    jest.useFakeTimers();
    registerMailLinks([{ id: `${TOKEN}.0`, href: "mailto:a@example.org", text: "" }]);
    clearMailLinkHandoff();
    const pending = resolveMailLink(`${TOKEN}.0`, 50);
    jest.advanceTimersByTime(50);
    await expect(pending).resolves.toBeNull();
  });

  it("evicts the oldest links beyond the cap", async () => {
    jest.useFakeTimers();
    registerMailLinks(
      Array.from({ length: MAIL_LINK_REGISTRY_LIMIT + 1 }, (_, index) => ({
        id: `${TOKEN}.${index}`,
        href: `mailto:u${index}@example.org`,
        text: "",
      })),
    );
    const evicted = resolveMailLink(`${TOKEN}.0`, 50);
    jest.advanceTimersByTime(50);
    await expect(evicted).resolves.toBeNull();
    await expect(resolveMailLink(`${TOKEN}.${MAIL_LINK_REGISTRY_LIMIT}`)).resolves.toMatchObject({
      href: `mailto:u${MAIL_LINK_REGISTRY_LIMIT}@example.org`,
    });
  });

  it("takes the link id from the fragment and drops it from history", () => {
    window.history.replaceState(null, "", `/mail#${TOKEN}.2`);
    expect(takeMailLinkFragment()).toBe(`${TOKEN}.2`);
    expect(window.location.href).toBe(`${window.location.origin}/mail`);
    expect(takeMailLinkFragment()).toBe("");
  });
});

describe("splitMailLinkUrl", () => {
  it("sets the site apart from the rest of its address", () => {
    expect(splitMailLinkUrl("https://tickets.example.com:8443/order/1042?id=1#a")).toEqual({
      before: "https://",
      host: "tickets.example.com:8443",
      after: "/order/1042?id=1#a",
    });
  });

  it("names the site that opens, not one written before the @", () => {
    const url = new URL("https://bank.example:x@login.example/bank.example").href;
    expect(splitMailLinkUrl(url)).toEqual({ before: "https://bank.example:x@", host: "login.example", after: "/bank.example" });
    expect(splitMailLinkUrl("https://login.example@login.example/@x").before).toBe("https://login.example@");
  });

  it("keeps the site whole when the text around it is too long to show", () => {
    const { before, host, after } = splitMailLinkUrl(`https://${"bank.example".repeat(60)}@evil.example/${"a".repeat(900)}`);
    expect(host).toBe("evil.example");
    expect(before).toHaveLength(301);
    expect(after).toHaveLength(301);
  });
});
