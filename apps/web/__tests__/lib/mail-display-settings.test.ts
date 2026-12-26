/** @jest-environment jsdom */

import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  DEFAULT_MAIL_DISPLAY_SETTINGS,
  readMailDisplaySettings,
  shouldBlockRemoteImages,
  isTrustedSender,
  addTrustedSender,
  removeTrustedSender,
  resolveMailRendersDark,
  resolveReaderRemoteContent,
  writeMailDisplaySettings,
} from "@/lib/mail/mail-display-settings";
import { prepareMailReader } from "@workspace/mail-reader";
import { clearLocalMailSettings } from "@/lib/mail/mail-settings-storage";

function hasRemoteContentIn(html: string): boolean {
  return prepareMailReader({
    html,
    appIsDark: false,
    emailAppearance: "auto",
    flipped: false,
    blockRemoteImages: true,
    blockTrackingPixels: true,
    darkCanvas: "#1a1a1a",
  }).analysis.hasRemoteContent;
}

describe("mail-display-settings", () => {
  beforeEach(() => {
    clearLocalMailSettings();
    localStorage.clear();
  });

  it("leaves no hidden folders behind for the next account", () => {
    localStorage.setItem("mail:hiddenMailboxIds:v1", "[\"d\"]");
    localStorage.setItem("mail:hiddenMailboxIds", "[\"e\"]");
    clearLocalMailSettings();
    expect(localStorage).toHaveLength(0);
  });

  it("defaults to asking before remote content and the automatic email appearance", () => {
    expect(DEFAULT_MAIL_DISPLAY_SETTINGS.externalContentPolicy).toBe("ask");
    expect(DEFAULT_MAIL_DISPLAY_SETTINGS.emailAppearance).toBe("auto");
    expect(DEFAULT_MAIL_DISPLAY_SETTINGS.hideInlineImageAttachments).toBe(true);
  });

  it("blocks remote images when nothing is stored", () => {
    const settings = readMailDisplaySettings();
    expect(settings.externalContentPolicy).toBe("ask");
    expect(
      shouldBlockRemoteImages({
        policy: settings.externalContentPolicy,
        allowExternalContent: false,
        senderEmail: "alice@example.com",
        trustedSenders: settings.trustedSenders,
      }),
    ).toBe(true);
  });

  it("keeps an explicitly stored allow policy", () => {
    localStorage.setItem(
      "mail:displaySettings",
      JSON.stringify({ externalContentPolicy: "allow" }),
    );
    expect(readMailDisplaySettings().externalContentPolicy).toBe("allow");
  });

  it("migrates the legacy block-remote-images flag", () => {
    localStorage.setItem("mail:blockRemoteImages", "true");
    expect(readMailDisplaySettings().externalContentPolicy).toBe("block");
  });

  it("blocks remote images for ask policy until explicitly allowed", () => {
    expect(
      shouldBlockRemoteImages({
        policy: "ask",
        allowExternalContent: false,
        senderEmail: "alice@example.com",
        trustedSenders: [],
      }),
    ).toBe(true);
    expect(
      shouldBlockRemoteImages({
        policy: "ask",
        allowExternalContent: true,
        senderEmail: "alice@example.com",
        trustedSenders: [],
      }),
    ).toBe(false);
  });

  it("allows trusted senders to bypass ask policy", () => {
    const settings = addTrustedSender("Alice@Example.com");
    expect(isTrustedSender("alice@example.com", settings)).toBe(true);
    expect(
      shouldBlockRemoteImages({
        policy: "ask",
        allowExternalContent: false,
        senderEmail: "alice@example.com",
        trustedSenders: settings.trustedSenders,
      }),
    ).toBe(false);
  });

  it.each([
    ["unquoted src", "<img src=https://example.com/a.png>"],
    ["protocol-relative src", '<img src="//example.com/a.png">'],
    ["entity-encoded scheme", '<img src="https&#58;//example.com/a.png">'],
    [
      "table background",
      '<table><tr><td background="https://example.com/bg.png">Hi</td></tr></table>',
    ],
    [
      "entity-quoted css url",
      '<div style="background-image:url(&quot;https://example.com/bg.png&quot;)">Hi</div>',
    ],
  ])("offers to load remote content in a %s", (_label, html) => {
    const hasRemoteContent = hasRemoteContentIn(html);
    expect(
      resolveReaderRemoteContent({
        settings: DEFAULT_MAIL_DISPLAY_SETTINGS,
        hasRemoteContent,
        senderEmail: "alice@example.com",
        loadedForMessage: false,
      }).prompt,
    ).toEqual({ canLoadOnce: true, canTrustSender: true });
  });

  it.each([
    ["plain text", "<p>Hello</p>"],
    ["inline cid image", '<img src="cid:img@x">'],
    ["tracking pixel", '<img src="https://example.com/p.gif" width="1" height="1">'],
  ])("does not prompt for a %s", (_label, html) => {
    expect(
      hasRemoteContentIn(html),
    ).toBe(false);
  });

  it("renders dark only in a dark app and never under the original appearance", () => {
    const base = { appIsDark: true, designed: false, flipped: false };
    expect(resolveMailRendersDark({ ...base, emailAppearance: "auto" })).toBe(true);
    expect(resolveMailRendersDark({ ...base, emailAppearance: "original" })).toBe(false);
    expect(resolveMailRendersDark({ ...base, appIsDark: false, emailAppearance: "dark" })).toBe(false);
  });

  it("always blocks remote images when policy is block", () => {
    expect(
      shouldBlockRemoteImages({
        policy: "block",
        allowExternalContent: true,
        senderEmail: "alice@example.com",
        trustedSenders: ["alice@example.com"],
      }),
    ).toBe(true);
  });

  it("deduplicates trusted senders when adding", () => {
    addTrustedSender("alice@example.com");
    const again = addTrustedSender("Alice@Example.com");
    expect(again.trustedSenders).toEqual(["alice@example.com"]);
  });

  it("never persists trusted sender addresses as plaintext", () => {
    addTrustedSender("alice@example.com");
    expect(localStorage.getItem("mail:displaySettings")).not.toContain("alice@example.com");
    expect(readMailDisplaySettings().trustedSenders).toEqual(["alice@example.com"]);
    clearLocalMailSettings();
    expect(readMailDisplaySettings().trustedSenders).toEqual([]);
  });

  it("removes the old plaintext copy while retaining legacy trusted senders", () => {
    localStorage.setItem("mail:displaySettings", JSON.stringify({ trustedSenders: ["legacy@example.com"] }));
    expect(readMailDisplaySettings().trustedSenders).toEqual(["legacy@example.com"]);
    expect(localStorage.getItem("mail:displaySettings")).not.toContain("legacy@example.com");
  });

  it("keeps the link confirmation switch and a newer client's keys in local storage", () => {
    expect(readMailDisplaySettings().confirmExternalLinks).toBe(true);
    localStorage.setItem("mail:displaySettings", JSON.stringify({ futureKey: "kept" }));
    writeMailDisplaySettings((current) => ({ ...current, confirmExternalLinks: false }), {
      sync: false,
    });
    expect(readMailDisplaySettings()).toMatchObject({
      confirmExternalLinks: false,
      futureKey: "kept",
    });
  });

  it("removes trusted senders case-insensitively", () => {
    addTrustedSender("alice@example.com");
    const next = removeTrustedSender("Alice@Example.com");
    expect(next.trustedSenders).toEqual([]);
    expect(isTrustedSender("alice@example.com", next)).toBe(false);
  });

  it("reads persisted settings from storage", () => {
    const stored = readMailDisplaySettings();
    expect(stored.externalContentPolicy).toMatch(/^(ask|block|allow)$/);
    expect(stored.emailAppearance).toMatch(/^(auto|dark|original)$/);
    expect(typeof stored.blockTrackingPixels).toBe("boolean");
  });
});
