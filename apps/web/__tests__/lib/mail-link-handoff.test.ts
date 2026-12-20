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
  startMailLinkResponder,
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
