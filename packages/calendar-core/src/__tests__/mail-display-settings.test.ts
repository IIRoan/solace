import { describe, expect, it } from "@jest/globals";
import {
  DEFAULT_MAIL_DISPLAY_SETTINGS,
  isTrustedSender,
  parseMailDisplaySettings,
  resolveMailRendersDark,
  resolveReaderRemoteContent,
  serializeMailDisplaySettings,
  withTrustedSender,
  withoutTrustedSender,
  type MailDisplaySettings,
} from "../mail-display-settings";

function settings(patch: Partial<MailDisplaySettings> = {}): MailDisplaySettings {
  return { ...DEFAULT_MAIL_DISPLAY_SETTINGS, ...patch };
}

function resolveFor(input: {
  settings: MailDisplaySettings;
  remote?: boolean;
  senderEmail: string | null;
  loadedForMessage: boolean;
}) {
  return resolveReaderRemoteContent({
    settings: input.settings,
    hasRemoteContent: input.remote ?? true,
    senderEmail: input.senderEmail,
    loadedForMessage: input.loadedForMessage,
  });
}

describe("mail display settings", () => {
  it("defaults to asking before loading remote content", () => {
    expect(DEFAULT_MAIL_DISPLAY_SETTINGS.externalContentPolicy).toBe("ask");
    expect(parseMailDisplaySettings(null).externalContentPolicy).toBe("ask");
    expect(parseMailDisplaySettings("{not json").externalContentPolicy).toBe("ask");
  });

  it("blocks remote images by default and offers both opt-ins", () => {
    const result = resolveFor({
      settings: DEFAULT_MAIL_DISPLAY_SETTINGS,
      senderEmail: "news@example.com",
      loadedForMessage: false,
    });
    expect(result.blockRemoteImages).toBe(true);
    expect(result.prompt).toEqual({ canLoadOnce: true, canTrustSender: true });
  });

  it("loads remote images once for a single message", () => {
    const result = resolveFor({
      settings: DEFAULT_MAIL_DISPLAY_SETTINGS,
      senderEmail: "news@example.com",
      loadedForMessage: true,
    });
    expect(result.blockRemoteImages).toBe(false);
    expect(result.prompt).toBeNull();
  });

  it("loads remote images automatically for trusted senders", () => {
    const trusted = withTrustedSender(DEFAULT_MAIL_DISPLAY_SETTINGS, " News@Example.com ");
    expect(trusted.trustedSenders).toEqual(["news@example.com"]);
    expect(isTrustedSender("NEWS@example.com", trusted)).toBe(true);
    const result = resolveFor({
      settings: trusted,
      senderEmail: "news@example.com",
      loadedForMessage: false,
    });
    expect(result.blockRemoteImages).toBe(false);
    expect(withoutTrustedSender(trusted, "news@example.com").trustedSenders).toEqual([]);
  });

  it("never loads remote images under the block policy, even for trusted senders", () => {
    const blocked = withTrustedSender(settings({ externalContentPolicy: "block" }), "a@b.co");
    const result = resolveFor({
      settings: blocked,
      senderEmail: "a@b.co",
      loadedForMessage: true,
    });
    expect(result.blockRemoteImages).toBe(true);
    expect(result.prompt).toEqual({ canLoadOnce: false, canTrustSender: false });
  });

  it("allows remote images without a prompt under the allow policy", () => {
    const result = resolveFor({
      settings: settings({ externalContentPolicy: "allow" }),
      senderEmail: "a@b.co",
      loadedForMessage: false,
    });
    expect(result).toEqual({ blockRemoteImages: false, prompt: null });
  });

  it("shows no prompt when the message has no remote content", () => {
    const result = resolveFor({
      settings: DEFAULT_MAIL_DISPLAY_SETTINGS,
      remote: false,
      senderEmail: "a@b.co",
      loadedForMessage: false,
    });
    expect(result.blockRemoteImages).toBe(true);
    expect(result.prompt).toBeNull();
  });

  it("does not offer trust without a sender address", () => {
    const result = resolveFor({
      settings: DEFAULT_MAIL_DISPLAY_SETTINGS,
      senderEmail: null,
      loadedForMessage: false,
    });
    expect(result.prompt).toEqual({ canLoadOnce: true, canTrustSender: false });
  });

  it("migrates legacy values and round-trips stored settings", () => {
    expect(parseMailDisplaySettings(null, { blockRemoteImages: "true" }).externalContentPolicy).toBe(
      "block",
    );
    expect(parseMailDisplaySettings(null, { blockRemoteImages: "false" }).externalContentPolicy).toBe(
      "ask",
    );
    expect(parseMailDisplaySettings(JSON.stringify({ emailAlwaysLightMode: true })).emailAppearance).toBe(
      "original",
    );
    expect(parseMailDisplaySettings(JSON.stringify({ emailAppearance: "light" })).emailAppearance).toBe("original");
    expect(parseMailDisplaySettings(JSON.stringify({ mailDarkMode: true })).emailAppearance).toBe("auto");
    const stored = settings({
      externalContentPolicy: "allow",
      emailAppearance: "original",
      trustedSenders: ["a@b.co"],
      blockTrackingPixels: false,
    });
    expect(parseMailDisplaySettings(serializeMailDisplaySettings(stored))).toEqual(stored);
  });

  it("confirms external links by default and keeps an explicit choice and unknown keys", () => {
    expect(DEFAULT_MAIL_DISPLAY_SETTINGS.confirmExternalLinks).toBe(true);
    expect(parseMailDisplaySettings(JSON.stringify({ confirmExternalLinks: 0 })).confirmExternalLinks).toBe(true);
    expect(
      parseMailDisplaySettings(JSON.stringify({ confirmExternalLinks: false, futureKey: "x" })),
    ).toMatchObject({ confirmExternalLinks: false, futureKey: "x" });
  });

  it("drops invalid and duplicate trusted senders", () => {
    const parsed = parseMailDisplaySettings(
      JSON.stringify({ trustedSenders: ["A@b.co", "a@b.co", 3, ""] }),
    );
    expect(parsed.trustedSenders).toEqual(["a@b.co"]);
  });

  it("darkens plain mail under auto and leaves designed mail its own colors", () => {
    const base = { appIsDark: true, designed: false, flipped: false };
    expect(DEFAULT_MAIL_DISPLAY_SETTINGS.emailAppearance).toBe("auto");
    expect(resolveMailRendersDark({ ...base, emailAppearance: "auto" })).toBe(true);
    expect(resolveMailRendersDark({ ...base, emailAppearance: "auto", designed: true })).toBe(false);
    expect(resolveMailRendersDark({ ...base, emailAppearance: "dark", designed: true })).toBe(true);
    expect(resolveMailRendersDark({ ...base, emailAppearance: "original" })).toBe(false);
  });

  it("flips one message with the reader toggle and never darkens in a light app", () => {
    expect(resolveMailRendersDark({ appIsDark: true, emailAppearance: "auto", designed: true, flipped: true })).toBe(true);
    expect(resolveMailRendersDark({ appIsDark: true, emailAppearance: "dark", designed: false, flipped: true })).toBe(false);
    expect(resolveMailRendersDark({ appIsDark: false, emailAppearance: "dark", designed: false, flipped: true })).toBe(false);
  });
});
