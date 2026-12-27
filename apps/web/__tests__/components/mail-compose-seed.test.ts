/** @jest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { buildDraftSeed, buildForwardSeed, buildMailtoSeed, buildOpenNewComposeSeed, buildReplySeed } from "@/components/mail/mail-compose-seed";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import { MAX_MAIL_DISPLAY_CHARACTERS } from "@workspace/calendar-core/mail-mime-limits";

const HOSTILE = '<div data-quoted-html><img src="x" onerror="window.alert(1)"></div>';
const DATE_OPTIONS = { timeFormat: "24h" as const, timezone: "Europe/Amsterdam" };

const identities: JmapIdentity[] = [
  { id: "primary", email: "me@solace.test", name: "Me" },
  { id: "alias", email: "alias@solace.test", name: "Alias" },
];

const conversation: JmapEmailMessage = {
  id: "conversation",
  subject: "Plans",
  from: [{ email: "sender@solace.test" }],
  replyTo: [{ email: "reply@solace.test" }],
  to: [{ email: "me@solace.test" }, { email: "other@solace.test" }],
  cc: [{ email: "alias@solace.test" }, { email: "copy@solace.test" }, { email: "other@solace.test" }],
  receivedAt: "2026-11-10T10:00:00Z",
};

const HELLO = { text: "Hello", html: null };

it("reopens a draft with a megabyte inline image without shortening the stored HTML", () => {
  const html = '<p>Screenshot</p><img src="data:image/png;base64,' + "A".repeat(1_400_000) + '">';
  const seed = buildDraftSeed(conversation, identities, "primary", { plaintext: "Screenshot", html });
  expect(seed.patch.composeHtmlBody).toBe(html);
  expect(seed.patch.composeBody).toBe("Screenshot");
});

it("reopens a reply draft in the conversation it answers and a new draft in none", () => {
  const reply: JmapEmailMessage = { ...conversation, id: "draft", threadId: "thread", messageId: ["draft@solace.test"], inReplyTo: ["parent@solace.test"], references: ["root@solace.test", "parent@solace.test"] };
  expect(buildDraftSeed(reply, identities, "primary").patch.composeReplyContext).toEqual({ threadId: "thread", inReplyTo: ["parent@solace.test"], references: ["root@solace.test", "parent@solace.test"], draftFrom: "sender@solace.test", answersMasked: false });
  const fresh = buildDraftSeed({ ...reply, inReplyTo: undefined, references: undefined }, identities, "primary").patch.composeReplyContext;
  expect(fresh).toEqual({ threadId: "thread", inReplyTo: undefined, references: undefined, draftFrom: "sender@solace.test", answersMasked: false });
});

it("bounds replies and forwards and keeps a visible shortening marker in the quote", () => {
  const text = "x".repeat(MAX_MAIL_DISPLAY_CHARACTERS) + "UNQUOTED_TAIL";
  for (const seed of [buildReplySeed(conversation, { text, html: null }, identities, "primary", DATE_OPTIONS), buildForwardSeed(conversation, { text, html: null }, identities, "primary", DATE_OPTIONS)]) {
    expect(seed.patch.composeBody).toContain("[Earlier message shortened.]");
    expect(seed.patch.composeBody).not.toContain("UNQUOTED_TAIL");
  }
});

it.each([false, true])("a forward says who the mail was sent and copied to (plain text %s)", (plainTextMode) => {
  localStorage.setItem("mail:composeSettings", JSON.stringify({ plainTextMode }));
  const { patch } = buildForwardSeed(conversation, HELLO, identities, "primary", DATE_OPTIONS);
  localStorage.removeItem("mail:composeSettings");
  for (const line of ["To: me@solace.test, other@solace.test", "Cc: alias@solace.test, copy@solace.test, other@solace.test"]) {
    expect(patch.composeBody).toContain(`\n${line}\n`);
    if (!plainTextMode) expect(patch.composeHtmlBody).toContain(`<br>${line}<br>`);
  }
});

it("reply all preserves other recipients and Cc while excluding all self identities", () => {
  const seed = buildReplySeed(conversation, HELLO, identities, "primary", DATE_OPTIONS, "reply-all");

  expect(seed.patch.composeTo).toBe("reply@solace.test");
  expect(seed.patch.composeCc).toBe("other@solace.test, copy@solace.test");
  expect(seed.patch.composeBcc).toBe("");
  expect(seed.patch.composeMode).toBe("reply");
});

it("reply all preserves original To and Cc when replying to a self-sent message", () => {
  const seed = buildReplySeed({ ...conversation, from: [{ email: "alias@solace.test" }], replyTo: [] }, HELLO, identities, "primary", DATE_OPTIONS, "reply-all");
  expect(seed.patch.composeTo).toBe("other@solace.test");
  expect(seed.patch.composeCc).toBe("copy@solace.test");
});

it("reply all excludes a verified SimpleLogin alias and uses its reverse alias", () => {
  const message: JmapEmailMessage = {
    ...conversation,
    to: [{ email: "shop@alias.example.net" }, { email: "me@solace.test" }],
    cc: [{ email: "copy@solace.test" }],
    replyTo: [{ email: "sender_at_shop_example_abc@simplelogin.co" }],
    "header:Delivered-To:asAddresses:all": [[{ email: "me@solace.test" }]],
    "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
    "header:X-Solace-SimpleLogin:asText": "forward",
    "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "shop@alias.example.net" }],
  };
  const seed = buildReplySeed(message, HELLO, identities, "primary", DATE_OPTIONS, "reply-all");
  expect(seed.patch.composeTo).toBe("sender_at_shop_example_abc@simplelogin.co");
  expect(seed.patch.composeCc).toBe("copy@solace.test");
});

it("ordinary reply keeps only Reply-To and preserves the same quote", () => {
  const reply = buildReplySeed(conversation, HELLO, identities, "primary", DATE_OPTIONS);
  const replyAll = buildReplySeed(conversation, HELLO, identities, "primary", DATE_OPTIONS, "reply-all");

  expect(reply.patch.composeTo).toBe("reply@solace.test");
  expect(reply.patch.composeCc).toBe("");
  expect(reply.patch.composeBody).toBe(replyAll.patch.composeBody);
  expect(reply.patch.composeHtmlBody).toBe(replyAll.patch.composeHtmlBody);
  expect(reply.identityId).toBe(replyAll.identityId);
});

it("escapes the sender name and plain-text body in the reply quote", () => {
  const seed = buildReplySeed(
    { id: "m1", subject: "Hi", from: [{ name: HOSTILE, email: "a@solace.onl" }], receivedAt: "2026-10-01T10:00:00Z" },
    { text: "1 < 2 & <b>bold</b>", html: null },
    [],
    null,
    DATE_OPTIONS,
  );
  const html = seed.patch.composeHtmlBody ?? "";

  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;div data-quoted-html&gt;");
  expect(html).toContain("1 &lt; 2 &amp; &lt;b&gt;bold&lt;/b&gt;");
});

it("escapes the sender and subject in the forward header", () => {
  const seed = buildForwardSeed(
    { id: "m1", subject: HOSTILE, from: [{ name: `Eve ${HOSTILE}`, email: "e@solace.onl" }], receivedAt: "2026-10-01T10:00:00Z" },
    { text: "body", html: null },
    [],
    null,
    DATE_OPTIONS,
  );
  const html = seed.patch.composeHtmlBody ?? "";

  expect(html).not.toContain("<img");
  expect(html).toContain("Subject: &lt;div data-quoted-html&gt;");
  expect(html).toContain("From: Eve &lt;div data-quoted-html&gt;");
});

it("seeds a new message from a mailto link with its body above the signature", () => {
  const signed: JmapIdentity[] = [{ id: "primary", email: "me@solace.test", name: "Me", textSignature: "Me\nSolace" }];
  const draft = { to: ["a@example.org", "b@example.org"], cc: ["c@example.org"], bcc: ["d@example.org"], subject: "Hi", body: "<Hello>\nthere" };
  const rich = buildMailtoSeed(draft, signed, "primary");
  expect(rich.patch).toMatchObject({
    composeTo: "a@example.org, b@example.org",
    composeCc: "c@example.org",
    composeBcc: "d@example.org",
    composeSubject: "Hi",
    composeMode: "new",
    isComposeOpen: true,
  });
  expect(rich.patch.composeHtmlBody).toMatch(/^<p>&lt;Hello&gt;<br>there<\/p><p><\/p>.*Solace/s);

  localStorage.setItem("mail:composeSettings", JSON.stringify({ plainTextMode: true }));
  try {
    const plain = buildMailtoSeed(draft, signed, "primary");
    expect(plain.patch.composeHtmlBody).toBe("");
    expect(plain.patch.composeBody).toMatch(/^<Hello>\nthere\n\n-- \nMe\nSolace$/);
  } finally {
    localStorage.removeItem("mail:composeSettings");
  }
});

describe("the signature a compose opens with", () => {
  const signed: JmapIdentity[] = [{ id: "primary", email: "me@solace.test", name: "Me", textSignature: "Me\nSolace" }];
  const BLOCK = '<p data-signature-block="separator">-- </p><p>Me<br>Solace</p><p data-signature-block="end"></p>';
  const withSettings = (settings: object, run: () => void) => {
    localStorage.setItem("mail:composeSettings", JSON.stringify(settings));
    try {
      run();
    } finally {
      localStorage.removeItem("mail:composeSettings");
    }
  };

  it("puts a new message's signature below an empty writing line", () => {
    expect(buildOpenNewComposeSeed(signed, "primary").patch).toMatchObject({ composeBody: "", composeHtmlBody: `<p></p>${BLOCK}` });
    withSettings({ plainTextMode: true }, () => {
      expect(buildOpenNewComposeSeed(signed, "primary").patch).toMatchObject({ composeBody: "\n\n-- \nMe\nSolace", composeHtmlBody: "" });
    });
    withSettings({ plainTextMode: true, signatureSeparatorEnabled: false }, () => {
      expect(buildOpenNewComposeSeed(signed, "primary").patch.composeBody).toBe("\n\nMe\nSolace");
    });
  });

  it("puts a reply's signature above the quote or at the very bottom, as the signature position says", () => {
    withSettings({ replySignaturePosition: "above_quote" }, () => {
      expect(buildReplySeed(conversation, HELLO, signed, "primary", DATE_OPTIONS).patch.composeHtmlBody).toMatch(
        new RegExp(`^<p></p>${BLOCK}<div><p>On .+ wrote:</p></div><div data-quoted-html>`),
      );
    });
    withSettings({ replySignaturePosition: "below_quote" }, () => {
      expect(buildReplySeed(conversation, HELLO, signed, "primary", DATE_OPTIONS).patch.composeHtmlBody).toMatch(
        new RegExp(`^<p></p><div><p>On .+ wrote:</p></div><div data-quoted-html>.*</div>${BLOCK}$`),
      );
    });
    withSettings({ plainTextMode: true, replySignaturePosition: "above_quote" }, () => {
      expect(buildReplySeed(conversation, HELLO, signed, "primary", DATE_OPTIONS).patch.composeBody).toMatch(
        /^\n\n-- \nMe\nSolace\n\nOn .+ wrote:\n> Hello$/,
      );
    });
    withSettings({ plainTextMode: true, replySignaturePosition: "below_quote" }, () => {
      expect(buildReplySeed(conversation, HELLO, signed, "primary", DATE_OPTIONS).patch.composeBody).toMatch(
        /^\n\nOn .+ wrote:\n> Hello\n\n-- \nMe\nSolace$/,
      );
    });
  });

  it("puts a forward's signature above or below the forwarded message", () => {
    withSettings({ replySignaturePosition: "above_quote" }, () => {
      expect(buildForwardSeed(conversation, HELLO, signed, "primary", DATE_OPTIONS).patch.composeHtmlBody).toMatch(
        new RegExp(`^<p></p>${BLOCK}<div>---------- Forwarded message ----------`),
      );
    });
    withSettings({ plainTextMode: true, replySignaturePosition: "below_quote" }, () => {
      expect(buildForwardSeed(conversation, HELLO, signed, "primary", DATE_OPTIONS).patch.composeBody).toMatch(
        /^\n\n---------- Forwarded message ----------\n[\s\S]*\n\nHello\n\n-- \nMe\nSolace$/,
      );
    });
  });

  it("reopens a draft as saved, without adding a signature", () => {
    const seed = buildDraftSeed(conversation, signed, "primary", { plaintext: "Draft text", html: "<p>Draft text</p>" });
    expect(seed.patch).toMatchObject({ composeBody: "Draft text", composeHtmlBody: "<p>Draft text</p>" });
  });
});

it("quotes the words, not the markup, of an HTML-only message in a plain-text reply", () => {
  const html = [{ partId: "1", type: "text/html" }];
  const message = { ...conversation, textBody: html, htmlBody: html, bodyValues: { 1: { value: "<p>Lunch <b>today</b>?</p>" } } };
  for (const seed of [
    buildReplySeed(message, null, identities, "primary", DATE_OPTIONS),
    buildForwardSeed(message, null, identities, "primary", DATE_OPTIONS),
  ]) {
    expect(seed.patch.composeBody).toContain("Lunch today?");
    expect(seed.patch.composeBody).not.toContain("<b>");
  }
});

it.each([
  ["pgp_mime", { bodyStructure: { type: "multipart/encrypted" } }],
  ["inline_pgp", { textBody: [{ partId: "1" }], bodyValues: { 1: { value: "-----BEGIN PGP MESSAGE-----\n\nabc\n-----END PGP MESSAGE-----" } } }],
])("quotes an encrypted %s mail that has only HTML", (_state, encrypted) => {
  const message = { ...conversation, ...encrypted };
  for (const text of [null, " "]) {
    const decrypted = { text, html: '<p>Lunch <b>today</b>?</p><img src="x" onerror="alert(1)">' };
    for (const seed of [
      buildReplySeed(message, decrypted, identities, "primary", DATE_OPTIONS),
      buildForwardSeed(message, decrypted, identities, "primary", DATE_OPTIONS),
    ]) {
      expect(seed.patch.composeHtmlBody).toContain("<p>Lunch <b>today</b>?</p>");
      expect(seed.patch.composeHtmlBody).not.toContain("onerror");
      expect(seed.patch.composeBody).toContain("Lunch today?");
      expect(seed.patch.composeBody).not.toMatch(/<b>|BEGIN PGP/);
    }
  }
});

describe("the sender a compose opens with", () => {
  const plusMail: JmapEmailMessage = { ...conversation, to: [{ email: "me+shop@solace.test" }], cc: [] };
  beforeEach(() => localStorage.setItem("mail:composeSettings", JSON.stringify({ autoSelectReplyIdentity: true })));
  afterEach(() => localStorage.removeItem("mail:composeSettings"));

  it("answers from the plus address the message was sent to, and forwards from the mailbox", () => {
    const reply = buildReplySeed(plusMail, HELLO, identities, "alias", DATE_OPTIONS);
    expect(reply).toMatchObject({ identityId: "primary+shop", patch: { composeTo: "reply@solace.test", composeCc: "" } });
    expect(buildForwardSeed(plusMail, HELLO, identities, "alias", DATE_OPTIONS).identityId).toBe("primary");
  });

  it("keeps the chosen sender while automatic selection is off", () => {
    localStorage.removeItem("mail:composeSettings");
    expect(buildReplySeed(plusMail, HELLO, identities, "alias", DATE_OPTIONS).identityId).toBe("alias");
  });

  it("reopens a draft with the plus address it was saved from and remembers a sender that is gone", () => {
    const overrides = { plaintext: "Text", html: "" };
    const plus = buildDraftSeed({ ...conversation, from: [{ email: "Me+Shop@solace.test" }] }, identities, "alias", overrides);
    expect(plus.identityId).toBe("primary+shop");
    const gone = buildDraftSeed({ ...conversation, from: [{ email: "old@solace.test" }] }, identities, "alias", overrides);
    expect(gone).toMatchObject({ identityId: "alias", patch: { composeReplyContext: { draftFrom: "old@solace.test" } } });
  });

  it("remembers that a reply, and its saved draft, answers mail from a masked address", () => {
    const masked: JmapEmailMessage = { ...conversation, to: [{ email: "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test" }], cc: [] };
    const answers = (seed: ReturnType<typeof buildDraftSeed>) => seed.patch.composeReplyContext?.answersMasked;
    expect(answers(buildReplySeed(masked, HELLO, identities, "primary", DATE_OPTIONS))).toBe(true);
    expect(answers(buildReplySeed(conversation, HELLO, identities, "primary", DATE_OPTIONS))).toBe(false);
    const draft: JmapEmailMessage = { ...conversation, from: [{ email: "me@solace.test" }], keywords: { $draft: true, "$solace-masked-reply": true } };
    expect(answers(buildDraftSeed(draft, identities, "primary", { plaintext: "Text", html: "" }))).toBe(true);
  });
});
