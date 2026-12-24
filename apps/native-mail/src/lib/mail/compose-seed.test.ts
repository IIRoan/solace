import { buildDraftMethodCalls, MailServerError } from "@workspace/calendar-core";
import { MAX_MAIL_DISPLAY_CHARACTERS } from "@workspace/calendar-core/mail-mime-limits";
import { MAIL_DRAFT_TEXT_LIMITS } from "@workspace/calendar-core/mail-mime-parser";
import {
  composeReplyContext,
  decryptDraftFields,
  decryptQuoteSource,
  planComposeSeed,
  type ComposeSeedInput,
} from "./compose-seed";
import type { ComposeRequest } from "./compose-request";
import { decryptPgpMimeMessage } from "./mail-crypto";
import type { MailRuntime } from "./mail-runtime";
import type { JmapEmailMessage, JmapIdentity } from "./types";

jest.mock("./mail-crypto", () => ({
  decryptMailMessage: jest.fn(),
  decryptPgpMimeMessage: jest.fn(),
}));

const me: JmapIdentity = { id: "id-1", name: "Me", email: "me@example.com", textSignature: "Me" } as JmapIdentity;

const source: JmapEmailMessage = {
  id: "m1",
  subject: "Plans",
  from: [{ name: "Ann", email: "ann@example.com" }],
  to: [{ email: "me@example.com" }],
  cc: [{ email: "bo@example.com" }],
  receivedAt: "2026-10-25T08:05:00Z",
  textBody: [{ partId: "1" }],
  bodyValues: { "1": { value: "See you there" } },
};

function plan(overrides: Partial<ComposeSeedInput>) {
  return planComposeSeed({
    params: {},
    sourceMessage: source,
    settingsLoaded: true,
    replySignaturePosition: "below_quote",
    signatureOptions: { separator: true },
    signature: me,
    identities: [me],
    fromEmail: "me@example.com",
    dateOptions: { timeFormat: "24h", timezone: "Europe/Amsterdam" },
    runtime: {} as MailRuntime,
    plainTextMode: true,
    ...overrides,
  });
}

describe("planComposeSeed", () => {
  it("never seeds an oversized plaintext draft for editing or autosave", () => {
    const sourceMessage = { ...source, bodyValues: { "1": { value: "x".repeat(MAX_MAIL_DISPLAY_CHARACTERS + 1) } } };
    expect(plan({ params: { mode: "draft" }, sourceMessage })).toBeNull();
    expect(sourceMessage.bodyValues["1"].value).toHaveLength(MAX_MAIL_DISPLAY_CHARACTERS + 1);
  });
  it("bounds both quote paths and includes the shortening marker in the submitted text", () => {
    const sourceContent = { text: "x".repeat(MAX_MAIL_DISPLAY_CHARACTERS) + "UNQUOTED_TAIL", html: null };
    for (const mode of ["reply", "forward"] as const) {
      const seed = plan({ params: { mode }, sourceContent });
      expect(seed?.kind === "fields" && seed.fields.body).toContain("[Earlier message shortened.]");
      expect(seed?.kind === "fields" && seed.fields.body).not.toContain("UNQUOTED_TAIL");
    }
  });
  it("addresses a new message from a mailto with the name shown", () => {
    expect(plan({ params: { to: "ann@example.com", toName: "Ann" }, sourceMessage: null })).toEqual({
      kind: "fields",
      fields: { to: "Ann <ann@example.com>", cc: "", bcc: "", subject: "", body: "\n\n-- \nMe", htmlBody: "" },
    });
  });

  it("opens a new message with an empty writing line above the signature, once the mailbox is in", () => {
    expect(plan({ sourceMessage: null })).toEqual({
      kind: "fields",
      fields: { to: "", cc: "", bcc: "", subject: "", body: "\n\n-- \nMe", htmlBody: "" },
    });
    expect(plan({ sourceMessage: null, signatureOptions: { separator: false } })).toMatchObject({ fields: { body: "\n\nMe" } });
    expect(plan({ sourceMessage: null, signature: null })).toMatchObject({ fields: { body: "" } });
    expect(plan({ sourceMessage: null, runtime: undefined })).toBeNull();
    expect(plan({ sourceMessage: null, settingsLoaded: false })).toBeNull();
  });

  it("reopens an undone send from its form before loading the source", () => {
    const fields = { to: "ann@example.com", cc: "", bcc: "", subject: "Plans", body: "Hi", htmlBody: "<p>Hi</p>" };
    const attachments = [{ id: "a", name: "a.txt", type: "text/plain", size: 1, bytes: new Uint8Array([1]) }];
    expect(plan({ params: { mode: "reply", messageId: "m", restore: { fields, attachments, draftId: "copy", replyContext: null } }, sourceMessage: null })).toEqual({
      kind: "fields", fields, draftId: "copy", restoredAttachments: attachments,
    });
  });

  it("fills every field from a mailto link in a message", () => {
    const mailto = { to: ["a@example.com", "b@example.com"], cc: ["c@example.com"], bcc: [], subject: "Hi", body: "Line one\nLine two" };
    expect(plan({ params: { mailto }, sourceMessage: null })).toEqual({
      kind: "fields",
      fields: { to: "a@example.com, b@example.com", cc: "c@example.com", bcc: "", subject: "Hi", body: "Line one\nLine two\n\n-- \nMe", htmlBody: "" },
    });
  });

  it("waits for the source message and compose settings", () => {
    expect(plan({ params: { mode: "reply" }, sourceMessage: null })).toBeNull();
    expect(plan({ params: { mode: "reply" }, settingsLoaded: false })).toBeNull();
  });

  it("replies to the sender with the quote and the signature below it", () => {
    const seed = plan({ params: { mode: "reply" } });
    expect(seed).toMatchObject({
      kind: "fields",
      fields: { to: "ann@example.com", cc: "", subject: "Re: Plans" },
    });
    expect(seed?.kind === "fields" && seed.fields.body).toMatch(/^\n\nOn .+, Ann wrote:\n> See you there\n\n-- \nMe$/);
  });

  it("replies to all with the signature above the quote when asked, and forwards", () => {
    const replyAll = plan({ params: { mode: "reply-all" }, replySignaturePosition: "above_quote" });
    expect(replyAll).toMatchObject({ fields: { to: "ann@example.com", cc: "bo@example.com" } });
    expect(replyAll?.kind === "fields" && replyAll.fields.body).toMatch(/^\n\n-- \nMe\n\nOn .+, Ann wrote:\n> See you there$/);

    const forward = plan({ params: { mode: "forward" }, replySignaturePosition: "above_quote" });
    expect(forward).toMatchObject({ fields: { to: "", subject: "Fwd: Plans" } });
    expect(forward?.kind === "fields" && forward.fields.body).toMatch(/^\n\n-- \nMe\n\n---------- Forwarded message ----------\n/);
  });

  it("matches web reply-all semantics for Reply-To, other recipients and self aliases", () => {
    const alias = { ...me, id: "alias", email: "alias@example.com" };
    const seed = plan({
      params: { mode: "reply-all" },
      identities: [me, alias],
      sourceMessage: {
        ...source,
        replyTo: [{ email: "reply@example.com" }],
        to: [{ email: "me@example.com" }, { email: "other@example.com" }],
        cc: [{ email: "alias@example.com" }, { email: "bo@example.com" }, { email: "other@example.com" }],
      },
    });
    expect(seed).toMatchObject({ fields: { to: "reply@example.com", cc: "other@example.com, bo@example.com", bcc: "" } });
  });

  it("reopens a plain draft with its id, headers and body, and adds no signature", () => {
    expect(plan({ params: { mode: "draft" } })).toEqual({
      kind: "fields",
      draftId: "m1",
      fields: { to: "me@example.com", cc: "bo@example.com", bcc: "", subject: "Plans", body: "See you there", htmlBody: "" },
    });
  });

  it("takes the text from the draft, and the files from the device, when only the draft has the last text", () => {
    const attachments = [{ id: "a", name: "a.txt", type: "text/plain", size: 1, bytes: new Uint8Array([1]) }];
    const params: ComposeRequest = { mode: "draft", messageId: "m1", restore: { fields: null, attachments, draftId: "m1", replyContext: null } };
    expect(plan({ params })).toMatchObject({ kind: "fields", draftId: "m1", fields: { body: "See you there" }, restoredAttachments: attachments });
    expect(plan({ params, sourceMessage: null })).toBeNull();
  });

  it("asks to decrypt an encrypted draft once the mailbox is unlocked", () => {
    const encrypted = {
      ...source,
      bodyValues: { "1": { value: "-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----" } },
    };
    expect(plan({ params: { mode: "draft" }, sourceMessage: encrypted })).toEqual({ kind: "decrypt-draft", draftId: "m1" });
    expect(plan({ params: { mode: "draft" }, sourceMessage: encrypted, runtime: undefined })).toBeNull();
  });

  it("decrypts an encrypted message before quoting it in a reply or forward", () => {
    const encrypted = {
      ...source,
      bodyValues: { "1": { value: "-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----" } },
    };
    for (const mode of ["reply", "reply-all", "forward"] as const) {
      expect(plan({ params: { mode }, sourceMessage: encrypted })).toEqual({ kind: "decrypt-source" });
      expect(plan({ params: { mode }, sourceMessage: encrypted, runtime: undefined })).toBeNull();
    }

    const reply = plan({ params: { mode: "reply" }, sourceMessage: encrypted, sourceContent: { text: "See you there", html: null } });
    const body = reply?.kind === "fields" ? reply.fields.body : "";
    expect(body).toContain("Ann wrote:\n> See you there");
    expect(body).not.toContain("BEGIN PGP");
  });
});

describe("planComposeSeed in rich compose", () => {
  const rich = (overrides: Partial<ComposeSeedInput>) => plan({ plainTextMode: false, ...overrides });
  const fields = (seed: ReturnType<typeof plan>) => (seed?.kind === "fields" ? seed.fields : null);

  it("opens a new message with an empty line above the marked signature, and a mailto body above both", () => {
    expect(fields(rich({ sourceMessage: null }))).toEqual({
      to: "", cc: "", bcc: "", subject: "",
      body: "--\nMe",
      htmlBody: '<p></p><p data-signature-block="separator">-- </p><p>Me</p><p data-signature-block="end"></p>',
    });
    const mailto = { to: ["a@example.com"], cc: [], bcc: [], subject: "Hi", body: "Line <one>\nLine two" };
    expect(fields(rich({ params: { mailto }, sourceMessage: null }))?.htmlBody).toBe(
      '<p>Line &lt;one&gt;<br>Line two</p><p data-signature-block="separator">-- </p><p>Me</p><p data-signature-block="end"></p>',
    );
    expect(fields(rich({ sourceMessage: null, signature: null }))?.htmlBody).toBe("");
  });

  it("quotes a reply's own HTML, sanitized, under an escaped header with the signature on the chosen side", () => {
    const sourceMessage: JmapEmailMessage = {
      ...source,
      from: [{ name: "Ann <boss>", email: "ann@example.com" }],
      htmlBody: [{ partId: "2" }],
      bodyValues: { ...source.bodyValues, "2": { value: '<p onclick="x()">See <b>you</b></p><img src="cid:logo@x">' } },
    };
    const below = fields(rich({ params: { mode: "reply" }, sourceMessage }))?.htmlBody ?? "";
    expect(below).toMatch(/^<p><\/p><div><p>On .+, Ann &lt;boss&gt; wrote:<\/p><\/div><div data-quoted-html><p>See <b>you<\/b><\/p><img src="data:image\/gif;base64,[^"]+" data-cid="logo@x"><\/div><p data-signature-block="separator">/);
    expect(below).not.toContain("onclick");
    const above = fields(rich({ params: { mode: "reply" }, sourceMessage, replySignaturePosition: "above_quote" }))?.htmlBody ?? "";
    expect(above.indexOf("data-signature-block")).toBeLessThan(above.indexOf("data-quoted-html"));
  });

  it("forwards with To and Cc in the header and a forward-marked quote", () => {
    const html = fields(rich({ params: { mode: "forward" } }))?.htmlBody ?? "";
    expect(html).toContain("---------- Forwarded message ----------<br>From: ann@example.com");
    expect(html).toContain("To: me@example.com<br>Cc: bo@example.com<br>Subject: Plans");
    expect(html).toContain('<div data-quoted-html="forward"><p>See you there</p></div>');
  });

  it("reopens a draft from its HTML, an older draft's markdown-lite text as formatting, else its text", () => {
    const withHtml: JmapEmailMessage = { ...source, htmlBody: [{ partId: "2" }], bodyValues: { ...source.bodyValues, "2": { value: "<p><u>Hi</u></p>" } } };
    expect(fields(rich({ params: { mode: "draft" }, sourceMessage: withHtml }))).toMatchObject({ htmlBody: "<p><u>Hi</u></p>", body: "Hi" });
    const legacy = { ...source, bodyValues: { "1": { value: "**Bold** plan" } } };
    expect(fields(rich({ params: { mode: "draft" }, sourceMessage: legacy }))?.htmlBody).toBe("<p><strong>Bold</strong> plan</p>");
    expect(fields(rich({ params: { mode: "draft" } }))?.htmlBody).toBe("<p>See you there</p>");
  });
});

describe("composeReplyContext", () => {
  const received: JmapEmailMessage = { ...source, threadId: "t", messageId: ["parent@example.com"], references: ["root@example.com"] };
  const lineage = { threadId: "t", inReplyTo: ["parent@example.com"], references: ["root@example.com", "parent@example.com"] };

  it("reads a reopened draft's conversation from its own headers, and gives a draft that answers nothing none", () => {
    const draft: JmapEmailMessage = { ...source, id: "d1", messageId: ["draft@example.com"], ...lineage };
    expect(composeReplyContext({ mode: "draft", messageId: "d1" }, draft)).toEqual(lineage);
    expect(composeReplyContext({ mode: "draft", messageId: "m1" }, { ...source, threadId: "t" })).toEqual({ threadId: "t", inReplyTo: undefined, references: undefined });
  });

  it("answers the source of a reply only, and keeps a restored message's conversation without its source", () => {
    expect(composeReplyContext({ mode: "reply-all", messageId: "m1" }, received)).toEqual(lineage);
    expect(composeReplyContext({ mode: "forward", messageId: "m1" }, received)).toBeNull();
    expect(composeReplyContext({}, null)).toBeNull();
    const restore = { fields: { to: "", cc: "", bcc: "", subject: "", body: "", htmlBody: "" }, attachments: [], draftId: "d1", replyContext: lineage };
    expect(composeReplyContext({ restore }, null)).toEqual(lineage);
  });
});

describe("decryptDraftFields", () => {
  const [[, emailSet]] = buildDraftMethodCalls({
    draftsMailboxId: "drafts",
    fromEmail: "me@example.com",
    to: ["ann@example.com"],
    subject: "Plans",
    ciphertext: { blobId: "sealed-draft", size: 512 },
  });
  const sealed = (emailSet.create as Record<string, JmapEmailMessage>).draft1;
  const draft: JmapEmailMessage = {
    ...sealed,
    id: "d1",
    to: [{ email: "ann@example.com" }],
  };

  it("says in plain words that a draft would not open, never what the server answered", async () => {
    jest.mocked(decryptPgpMimeMessage).mockRejectedValueOnce(new MailServerError("Blob download failed: internal detail"));
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toBe("Could not decrypt this draft.");
  });

  it("opens an HTML-only draft with all of its HTML, never its MIME source", async () => {
    const html = '<p>Screenshot</p><img src="data:image/png;base64,' + "A".repeat(1_400_000) + '">';
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext: null, html, signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toBeNull();
    expect(result.fields).toMatchObject({ body: "Screenshot", htmlBody: html });
  });

  it("refuses a draft that is only a photo, which the editor would save over empty", async () => {
    const attachments = [{ name: "trail.png", type: "image/png", content: new Uint8Array([1]) }];
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext: null, html: null, attachments, signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toContain("saved draft has not been changed");
  });

  it("refuses a raw MIME parse fallback even without HTML", async () => {
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext: "raw MIME after a parser failure", html: null, rawMimeFallback: true, signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toContain("saved draft has not been changed");
    expect(result.fields.body).toBe("");
  });

  it("keeps a real text part that happens to contain MIME-looking lines editable", async () => {
    const plaintext = "Content-Type: text/plain\n\nThis is what I wrote";
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext, html: "<p>This is what I wrote</p>", signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft, true);
    expect(result.error).toBeNull();
    expect(result.fields.body).toBe(plaintext);
  });

  it("applies the plain-text edit cap to real text even when it contains MIME-looking lines", async () => {
    const plaintext = "Content-Type: text/plain\n\n" + "x".repeat(MAX_MAIL_DISPLAY_CHARACTERS);
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext, html: "<p>A real alternative</p>", signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toContain("too large to edit");
    expect(result.fields.body).toBe("");
  });

  it("refuses a draft whose decoding stopped at the read limit, though the returned text is short", async () => {
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext: "decoded up to the limit", truncated: true, signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toContain("saved draft has not been changed");
    expect(result.fields.body).toBe("");
  });

  it("refuses an oversized decrypted draft without seeding any body for autosave", async () => {
    jest.mocked(decryptPgpMimeMessage).mockResolvedValueOnce({ plaintext: "x".repeat(MAX_MAIL_DISPLAY_CHARACTERS + 1), signatureVerificationState: "not_signed", hasVerifiedSignature: false });
    const result = await decryptDraftFields({} as MailRuntime, draft);
    expect(result.error).toContain("saved draft has not been changed");
    expect(result.fields.body).toBe("");
  });

  it("opens a stored PGP/MIME draft with its decrypted body", async () => {
    (decryptPgpMimeMessage as jest.Mock).mockResolvedValueOnce({
      plaintext: "Meet at nine",
      html: "<p>Meet at nine</p>",
    });
    const runtime = {} as MailRuntime;

    await expect(decryptDraftFields(runtime, draft)).resolves.toEqual({
      fields: { to: "ann@example.com", cc: "", bcc: "", subject: "Plans", body: "Meet at nine", htmlBody: "<p>Meet at nine</p>" },
      error: null,
    });
    expect(decryptPgpMimeMessage).toHaveBeenCalledWith(runtime, "d1", draft.bodyStructure, undefined, MAIL_DRAFT_TEXT_LIMITS);
  });

  it("still opens the headers with an error when the draft cannot be decrypted", async () => {
    (decryptPgpMimeMessage as jest.Mock).mockRejectedValueOnce(new Error("No key"));

    await expect(decryptDraftFields({} as MailRuntime, draft)).resolves.toEqual({
      fields: { to: "ann@example.com", cc: "", bcc: "", subject: "Plans", body: "", htmlBody: "" },
      error: "No key",
    });
  });
});

it("quotes a complete cached body but decrypts again for an offline preview", async () => {
  const cached = { plaintext: "Full message", hasVerifiedSignature: false, signatureVerificationState: "not_signed" as const };
  const decrypt = jest.mocked(decryptPgpMimeMessage);
  decrypt.mockClear();
  const runtime = {} as MailRuntime;
  await expect(decryptQuoteSource(runtime, source, cached)).resolves.toEqual({ text: "Full message", html: null });
  expect(decrypt).not.toHaveBeenCalled();
  decrypt.mockResolvedValueOnce(cached);
  await expect(decryptQuoteSource(runtime, source, {
    ...cached, plaintext: "Preview", offlinePreviewOnly: true,
  })).resolves.toEqual({ text: "Full message", html: null });
  expect(decrypt).toHaveBeenCalledTimes(1);
});

it.each([null, " "])("quotes the HTML of an encrypted mail whose text part is %j", async (plaintext) => {
  const html = '<p>Lunch <b>today</b>?</p><p>Bring:</p><ul><li>bread</li><li><a href="https://example.com/tea">tea</a></li></ul>';
  const cached = { plaintext, html: `<style>p { color: red }</style>${html}`, hasVerifiedSignature: false, signatureVerificationState: "not_signed" as const };
  const sourceMessage: JmapEmailMessage = { ...source, textBody: [], bodyValues: {}, bodyStructure: { type: "multipart/encrypted" } };
  const sourceContent = await decryptQuoteSource({} as MailRuntime, sourceMessage, cached);
  for (const mode of ["reply", "forward"] as const) {
    const rich = plan({ params: { mode }, sourceMessage, sourceContent, plainTextMode: false });
    expect(rich?.kind === "fields" && rich.fields.htmlBody).toContain(`<div data-quoted-html${mode === "forward" ? '="forward"' : ""}>${html}</div>`);
    const plain = plan({ params: { mode }, sourceMessage, sourceContent });
    const quote = "Lunch today?\n\nBring:\n\n- bread\n- tea <https://example.com/tea>";
    const body = plain?.kind === "fields" ? plain.fields.body : "";
    expect(body).toContain(`\n${mode === "reply" ? quote.replace(/^/gm, "> ") : quote}`);
  }
});
