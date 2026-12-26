/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { resolveMailServerLimits } from "@workspace/calendar-core";
import { toast } from "sonner";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

jest.mock("@workspace/ui/hooks", () => ({
  ...jest.requireActual<object>("@workspace/ui/hooks"),
  useIsMobile: () => false,
}));

jest.mock("@/hooks/use-compose-quoted-inline-images", () => ({
  useComposeQuotedInlineImages: () => undefined,
}));

jest.mock("@/components/mail/mail-avatar", () => ({
  SenderAvatar: () => null,
}));

jest.mock("@/hooks/use-recent-contacts", () => ({
  useRecentContacts: () => ({
    payload: { version: 1, contacts: [] },
    isAvailable: false,
    isLoading: false,
  }),
}));

const mockEditorFocus = jest.fn();
let mockUploadToEditor: ((file: File) => Promise<unknown>) | undefined;
const mockPrepareOutgoingImageFiles = jest.fn(async (files: File[]) =>
  files.map((file) => new File(["clean"], `clean-${file.name}`, { type: file.type })),
);

jest.mock("@/lib/mail/strip-image-metadata", () => ({
  prepareOutgoingImageFiles: (files: File[]) => mockPrepareOutgoingImageFiles(files),
}));

jest.mock("@workspace/mail-editor", () => ({
  ...jest.requireActual<object>("@workspace/mail-editor"),
  serializeEditorContent: () => "",
}));

jest.mock("@/components/mail/rich-text-editor", () => {
  const { useEffect, useRef } = jest.requireActual<typeof import("react")>("react");
  return {
    RichTextEditor: ({
      errorId,
      onEditorReady,
      onImageUpload,
    }: {
      errorId?: string;
      onEditorReady?: (editor: { commands: { focus: typeof mockEditorFocus }; isDestroyed: boolean }) => void;
      onImageUpload?: (file: File) => Promise<unknown>;
    }) => {
      const onEditorReadyRef = useRef(onEditorReady);
      useEffect(() => {
        onEditorReadyRef.current = onEditorReady;
        mockUploadToEditor = onImageUpload;
      });
      useEffect(() => {
        const editor = { commands: { focus: mockEditorFocus }, isDestroyed: false };
        onEditorReadyRef.current?.(editor);
        return () => {
          editor.isDestroyed = true;
        };
      }, []);
      return <div data-testid="editor" aria-describedby={errorId} />;
    },
  };
});

import { ComposeDialog, ComposeForm } from "@/components/mail/compose-dialog";
import { getMailComposeBridge } from "@/components/mail/mail-compose-bridge";
import { MailComposeProvider, useMailCompose, useMailComposeChrome } from "@/components/mail/mail-compose-context";
import type { ComposeScheduling } from "@/components/mail/compose-schedule-popover";
import type { JmapIdentity } from "@/lib/mail/types";

let container: HTMLDivElement;
let root: Root;
type SendOptions = { skipAttachmentCheck?: boolean; sendAt?: string };
let onSend: jest.Mock<(options?: SendOptions) => Promise<void>>;

const uploadImage = jest.fn(async (file: File) => ({ src: "data:image/png;base64,AA==", cid: `${file.name}@solace` }));

/** Another `editor` is another form over the same message, as the full editor is. */
function renderForms(autoFocusForm: boolean, isBusy = false, editor = "docked") {
  const form = (autoFocus: boolean) => (
    <ComposeForm
      key={`${editor}-${autoFocus}`}
      identities={[]}
      onImageUpload={uploadImage}
      fallbackFromEmail="me@solace.onl"
      onClose={jest.fn()}
      onSend={onSend}
      isBusy={isBusy}
      autoFocus={autoFocus}
    />
  );
  act(() => {
    root.render(
      <MailComposeProvider
        mailServerLimits={resolveMailServerLimits({})}
        quoteDateOptions={{ timeFormat: "24h" }}
      >
        {form(false)}
        {autoFocusForm ? form(true) : null}
      </MailComposeProvider>,
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onSend = jest.fn(async (_options?: SendOptions) => undefined);
  mockEditorFocus.mockClear();
  renderForms(false);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function button(name: string) {
  const match = Array.from(document.body.querySelectorAll("button")).find(
    (element) => element.textContent?.trim() === name,
  );
  if (!match) throw new Error(`No button named ${name}`);
  return match;
}

function field(label: string) {
  const labelElement = Array.from(container.querySelectorAll("label")).find(
    (element) => element.textContent === label,
  );
  const control = labelElement?.htmlFor
    ? document.getElementById(labelElement.htmlFor)
    : null;
  if (!(control instanceof HTMLInputElement)) throw new Error(`No field labelled ${label}`);
  return control;
}

function describedBy(element: HTMLElement) {
  return document.getElementById(element.getAttribute("aria-describedby") ?? "");
}

function type(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function drop(file: File) {
  const event = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: { files: [file], types: ["Files"] } });
  field("Subject").dispatchEvent(event);
  return event;
}

describe("ComposeForm", () => {
  it("keeps Send enabled and, on an incomplete send, shows each error in its field's row and focuses the first", () => {
    const send = button("Send");
    expect(send.disabled).toBe(false);

    act(() => send.click());

    expect(onSend).not.toHaveBeenCalled();
    const to = field("To");
    expect(document.activeElement).toBe(to);
    expect(to.getAttribute("aria-invalid")).toBe("true");
    const toError = describedBy(to);
    expect(toError?.textContent).toBe("Enter at least one recipient email address.");
    expect(toError?.parentElement?.contains(to)).toBe(true);
    expect(container.textContent).not.toContain("BCC");

    const subject = field("Subject");
    const subjectError = describedBy(subject);
    expect(subjectError?.textContent).toBe("Enter a subject line.");
    expect(subjectError?.parentElement?.contains(subject)).toBe(true);

    const editor = container.querySelector<HTMLElement>('[data-testid="editor"]');
    expect(editor && describedBy(editor)?.textContent).toBe("Write a message or attach a file.");

    type(to, "alice@example.com");
    expect(to.hasAttribute("aria-invalid")).toBe(false);
    expect(button("BCC")).toBeTruthy();
  });

  it("asks before Clear discards typed content", () => {
    const subject = field("Subject");
    type(subject, "Quarterly report");

    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Clear message"]')?.click());
    expect(document.body.textContent).toContain("Clear this message?");
    expect(subject.value).toBe("Quarterly report");

    act(() => button("Clear message").click());
    expect(field("Subject").value).toBe("");
  });

  it("shows the send shortcut the way this platform writes it", () => {
    expect(container.textContent).toContain("Ctrl+↵to send");
  });

  it("attaches picked photos only after removing their metadata", async () => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Attach files"]');
    if (!input) throw new Error("No attach input");
    const photo = new File(["exif"], "trip.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [photo], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(mockPrepareOutgoingImageFiles).toHaveBeenCalledWith([photo]);
    expect(container.textContent).toContain("clean-trip.jpg");
    expect(container.textContent).not.toContain("Remove trip.jpg");
  });

  it("sends only once a picked file has been read", async () => {
    type(field("To"), "alice@example.com");
    type(field("Subject"), "Trip");
    await act(async () => { drop(new File(["plan"], "plan.txt", { type: "text/plain" })); });
    let read = () => {};
    mockPrepareOutgoingImageFiles.mockImplementationOnce((files) => new Promise((resolve) => { read = () => resolve(files); }));
    await act(async () => { drop(new File(["photo"], "trip.jpg", { type: "image/jpeg" })); });
    await act(async () => { button("Send").click(); });
    expect(onSend).not.toHaveBeenCalled();
    expect(button("Send").getAttribute("aria-disabled")).toBe("true");
    await act(async () => { read(); });
    expect(button("Send").hasAttribute("aria-disabled")).toBe(false);
    await act(async () => { button("Send").click(); });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("holds Send back in the full editor too until a file picked before it opened has been read, and keeps the file", async () => {
    type(field("To"), "alice@example.com");
    type(field("Subject"), "Trip");
    let read = () => {};
    mockPrepareOutgoingImageFiles.mockImplementationOnce((files) => new Promise((resolve) => { read = () => resolve(files); }));
    await act(async () => { drop(new File(["photo"], "trip.jpg", { type: "image/jpeg" })); });
    renderForms(false, false, "full");
    await act(async () => { button("Send").click(); });
    expect(button("Send").getAttribute("aria-disabled")).toBe("true");
    await act(async () => { read(); });
    expect(button("Send").hasAttribute("aria-disabled")).toBe(false);
    await act(async () => { button("Send").click(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(getMailComposeBridge()?.getDraft().attachments.map(({ name }) => name)).toEqual(["trip.jpg"]);
  });

  it("puts a photo from the text into the full editor when that opened while the photo was prepared", async () => {
    act(() => getMailComposeBridge()?.openNewCompose());
    let prepared = () => {};
    uploadImage.mockImplementationOnce((file) => new Promise((resolve) => { prepared = () => resolve({ src: "data:image/png;base64,AA==", cid: `${file.name}@solace` }); }));
    let inserted: Promise<unknown> | undefined;
    await act(async () => { inserted = mockUploadToEditor?.(new File(["photo"], 'a "b".png', { type: "image/png" })); });
    renderForms(false, false, "full");
    expect(button("Send").getAttribute("aria-disabled")).toBe("true");
    await act(async () => { prepared(); });
    expect(await inserted).toBeNull();
    expect(button("Send").hasAttribute("aria-disabled")).toBe(false);
    expect(getMailComposeBridge()?.getDraft().htmlBody).toMatch(/^<p><img src="data:image\/png;base64,AA==" alt="a &quot;b&quot;\.png" data-cid="a (&quot;|")b\1\.png@solace"><\/p>/);
  });

  it.each(["read", "refused"])("ignores a file of a message that is gone by the time it is %s, and does not hold the next one back", async (outcome) => {
    act(() => getMailComposeBridge()?.openNewCompose());
    let settle = () => {};
    mockPrepareOutgoingImageFiles.mockImplementationOnce((files) => new Promise((resolve, reject) => {
      settle = () => (outcome === "read" ? resolve(files) : reject(new Error("Damaged")));
    }));
    await act(async () => { drop(new File(["photo"], "trip.jpg", { type: "image/jpeg" })); });
    expect(button("Send").getAttribute("aria-disabled")).toBe("true");
    act(() => getMailComposeBridge()?.seedNewMessage({ email: "carol@solace.test" }));
    expect(button("Send").hasAttribute("aria-disabled")).toBe(false);
    let read = () => {};
    mockPrepareOutgoingImageFiles.mockImplementationOnce((files) => new Promise((resolve) => { read = () => resolve(files); }));
    await act(async () => { drop(new File(["plan"], "plan.txt", { type: "text/plain" })); });
    await act(async () => { settle(); });
    expect(toast.error).not.toHaveBeenCalled();
    expect(button("Send").getAttribute("aria-disabled")).toBe("true");
    await act(async () => { read(); });
    expect(button("Send").hasAttribute("aria-disabled")).toBe(false);
    expect(getMailComposeBridge()?.getDraft().attachments.map(({ name }) => name)).toEqual(["plan.txt"]);
  });

  it("keeps the files of a message that is being sent", async () => {
    const remove = () => container.querySelector<HTMLButtonElement>('button[aria-label="Remove clean-trip.jpg"]');
    await act(async () => { drop(new File(["photo"], "trip.jpg", { type: "image/jpeg" })); });
    mockPrepareOutgoingImageFiles.mockClear();
    renderForms(false, true);
    await act(async () => {
      remove()?.click();
      drop(new File(["late"], "late.jpg", { type: "image/jpeg" }));
    });
    expect(remove()?.disabled).toBe(true);
    expect(mockPrepareOutgoingImageFiles).not.toHaveBeenCalled();
    renderForms(false);
    act(() => remove()?.click());
    expect(remove()).toBeNull();
  });
});

describe("ComposeForm autoFocus", () => {
  function waitForFrame() {
    return act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  }

  it("starts a new message in the To field", async () => {
    renderForms(true);
    await waitForFrame();

    const toFields = container.querySelectorAll<HTMLInputElement>('input[placeholder="recipient@example.com"]');
    expect(document.activeElement).toBe(toFields[1]);
    expect(mockEditorFocus).not.toHaveBeenCalled();
  });

  it("starts a reply at the top of the body", async () => {
    type(field("To"), "alice@example.com");
    renderForms(true);
    await waitForFrame();

    expect(mockEditorFocus).toHaveBeenCalledWith("start");
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the caret alone when a mode switch re-creates the editor", async () => {
    type(field("To"), "alice@example.com");
    renderForms(true);
    await waitForFrame();
    mockEditorFocus.mockClear();

    act(() => button("Plain text").click());
    act(() => button("Plain text").click());
    await waitForFrame();

    expect(mockEditorFocus).not.toHaveBeenCalled();
  });
});

describe("ComposeForm signatures, signing and scheduling", () => {
  const identities: JmapIdentity[] = [
    { id: "work", email: "alex@solace.onl", name: "Alex", textSignature: "Alex Doe\nSolace" },
    { id: "home", email: "alex@home.test", name: "Alex", textSignature: "Alex" },
  ];
  const scheduling: ComposeScheduling = {
    maxDelayedSendSeconds: 7 * 86_400,
    internalDomain: "solace.onl",
    timezone: "Europe/Amsterdam",
    timeFormat: "24h",
    weekStartsOn: 1,
  };

  function OpenCompose() {
    const { isComposeOpen } = useMailComposeChrome();
    const { composeMode } = useMailCompose();
    // Drafts open in the list's own editor, outside the compose window.
    return isComposeOpen || composeMode === "draft" ? (
      <ComposeForm
        identities={identities}
        fallbackFromEmail="alex@solace.onl"
        onClose={jest.fn()}
        onSend={onSend}
        isBusy={false}
        scheduling={scheduling}
      />
    ) : null;
  }

  function openNewCompose(settings: object) {
    localStorage.setItem("mail:composeSettings", JSON.stringify({ plainTextMode: true, ...settings }));
    // A fresh tree reads the settings just stored.
    act(() => root.render(null));
    act(() =>
      root.render(
        <MailComposeProvider
          identities={identities}
          mailServerLimits={resolveMailServerLimits({})}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <OpenCompose />
        </MailComposeProvider>,
      ),
    );
    act(() => getMailComposeBridge()?.openNewCompose());
    const body = container.querySelector("textarea");
    if (!body) throw new Error("No plain-text body");
    return body;
  }

  function edit(body: HTMLTextAreaElement, value: string) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(body, value);
      body.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function chooseFrom(identityId: string) {
    const email = identities.find((identity) => identity.id === identityId)?.email ?? "";
    const label = Array.from(container.querySelectorAll("label")).find((element) => element.textContent === "From");
    const trigger = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
    if (!trigger) throw new Error("No From picker");
    act(() => trigger.click());
    const option = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find((item) =>
      item.textContent?.includes(email),
    );
    if (!option) throw new Error(`No From option for ${email}`);
    act(() => option.click());
  }

  afterEach(() => localStorage.removeItem("mail:composeSettings"));

  it("opens a new message with the signature below an empty writing line and the caret at the top", () => {
    const body = openNewCompose({});
    expect(body.value).toBe("\n\n-- \nAlex Doe\nSolace");
    expect([body.selectionStart, body.selectionEnd]).toEqual([0, 0]);
  });

  it("swaps an unchanged signature for the new sender's and leaves an edited one alone", () => {
    const body = openNewCompose({});
    chooseFrom("home");
    expect(body.value).toBe("\n\n-- \nAlex");
    edit(body, "Hi\n\n-- \nAlex, edited");
    chooseFrom("work");
    expect(body.value).toBe("Hi\n\n-- \nAlex, edited");
  });

  it("removes the signature with No signature, adds it back from the picker and sends what is written", async () => {
    const body = openNewCompose({});
    const signaturePicker = container.querySelector<HTMLButtonElement>('button[aria-label="Signature"]');
    if (!signaturePicker) throw new Error("No signature picker");
    act(() => signaturePicker.click());
    act(() => button("No signature").click());
    expect(body.value).toBe("\n\n");
    act(() => signaturePicker.click());
    act(() => button("Account signatureAlex Doe Solace").click());
    expect(body.value).toBe("\n\n-- \nAlex Doe\nSolace");
    edit(body, "Hello");
    expect(getMailComposeBridge()?.getDraft().body).toBe("Hello");
  });

  it("shows that the message is signed only while signing is on", () => {
    openNewCompose({ signOutgoingMail: true });
    expect(container.textContent).toContain("Signed with your key");
    expect(container.textContent).toContain("Mail to Solace accounts is always signed inside its encryption.");
    openNewCompose({ signOutgoingMail: false });
    expect(container.textContent).not.toContain("Signed with your key");
  });

  it("says before sending which address the recipient sees when the expected one can't send", () => {
    openNewCompose({});
    const from = () => container.querySelector<HTMLButtonElement>("button[id$='-from']");
    const notice = () => document.getElementById(from()?.getAttribute("aria-describedby") ?? "")?.textContent;
    const masked = { id: "m", subject: "Order", from: [{ name: "Shop", email: "shop@example.com" }], to: [{ email: "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.onl" }] };
    act(() => getMailComposeBridge()?.seedReply(masked, { text: "Hello", html: null }));
    expect(notice()).toBe("You got this at a masked address, which can't send. The recipient will see alex@solace.onl.");
    const forward = {
      ...masked,
      to: [{ email: "shop-alias@example.com" }],
      replyTo: [{ email: "reply+abc@simplelogin.co" }],
      cc: [{ email: "ben@example.com" }],
      "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
      "header:X-Solace-SimpleLogin:asText": "forward",
      "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "shop-alias@example.com" }],
    };
    act(() => getMailComposeBridge()?.seedReply(forward, { text: "Hello", html: null }, "reply-all"));
    expect(notice()).toBe("You got this through your alias shop-alias@example.com. ben@example.com will see alex@solace.onl.");
    act(() => getMailComposeBridge()?.seedReply(forward, { text: "Hello", html: null }));
    expect(notice()).toBeUndefined();
    act(() => getMailComposeBridge()?.openNewCompose());
    expect(notice()).toBeUndefined();
    act(() => getMailComposeBridge()?.openDraftEditor({ id: "d", from: [{ email: "old@solace.onl" }] }, { plaintext: "Hi", html: "" }));
    expect(notice()).toBe("You can't send from old@solace.onl. This goes out from alex@solace.onl.");
  });

  it("only arms Schedule when a time is picked, and schedules when Schedule is pressed", async () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (media: string) => ({
        matches: false,
        media,
        onchange: null,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        dispatchEvent: () => false,
      }),
    });
    const body = openNewCompose({});
    type(field("To"), "sam@solace.onl");
    type(field("Subject"), "Plan");
    edit(body, "See you then");
    act(() => (container.querySelector('button[aria-label="Schedule send"]') as HTMLButtonElement).click());
    const preset = Array.from(document.body.querySelectorAll("button")).find((item) =>
      item.querySelector("span.tabular-nums"),
    );
    act(() => preset?.click());

    expect(onSend).not.toHaveBeenCalled();
    expect(container.querySelector('button[aria-label^="Scheduled for "]')).toBeTruthy();
    await act(async () => button("Schedule").click());
    expect(onSend).toHaveBeenCalledWith({ skipAttachmentCheck: false, sendAt: expect.any(String) });
  });

  it("keeps an armed send time with its message into the full editor, and drops it for the next message", () => {
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;
    let fields: ReturnType<typeof useMailCompose> | null = null;
    function Compose() {
      const currentChrome = useMailComposeChrome();
      const currentFields = useMailCompose();
      useEffect(() => {
        chrome = currentChrome;
        fields = currentFields;
      });
      const props = { identities, fallbackFromEmail: "alex@solace.onl", onClose: jest.fn(), onSend, isBusy: false, scheduling };
      return (
        <>
          <ComposeDialog {...props} />
          {currentChrome.isFullCompose ? <ComposeForm key={currentChrome.composeSessionId} {...props} /> : null}
        </>
      );
    }
    act(() => root.render(null));
    act(() =>
      root.render(
        <MailComposeProvider identities={identities} mailServerLimits={resolveMailServerLimits({})} quoteDateOptions={{ timeFormat: "24h" }}>
          <Compose />
        </MailComposeProvider>,
      ),
    );
    const armed = () => document.body.querySelector('button[aria-label^="Scheduled for "]');
    const invalid = () => document.body.querySelector('[aria-invalid="true"]');
    const pressSend = () =>
      act(() => Array.from(document.body.querySelectorAll("button")).find((item) => /^(Send|Schedule)$/.test(item.textContent ?? ""))?.click());

    act(() => getMailComposeBridge()?.openNewCompose());
    act(() => fields?.setScheduledSendAt("2030-01-02T07:00:00Z"));
    pressSend();
    expect(armed()).not.toBeNull();
    expect(invalid()).not.toBeNull();

    // New message closes this one and opens the next in one step.
    act(() => {
      chrome?.dismissCompose();
      getMailComposeBridge()?.openNewCompose();
    });
    expect(chrome).toMatchObject({ isComposeOpen: true });
    expect(armed()).toBeNull();
    expect(invalid()).toBeNull();

    act(() => fields?.setScheduledSendAt("2030-01-02T07:00:00Z"));
    act(() => {
      chrome?.setIsComposeOpen(false);
      chrome?.setIsFullCompose(true);
    });
    expect(armed()).not.toBeNull();
  });

  it("opens Schedule send from the chevron half of the Send button", () => {
    openNewCompose({});
    const schedule = container.querySelector('button[aria-label="Schedule send"]');
    expect(schedule?.parentElement?.contains(button("Send"))).toBe(true);
  });

  it("says the message is end-to-end encrypted only while every finished recipient is on Solace", () => {
    openNewCompose({});
    expect(container.textContent).not.toContain("end-to-end encrypted");
    const to = field("To");
    type(to, "sam@solace.onl");
    act(() => to.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(container.textContent).toContain("End-to-end encrypted");
    expect(container.querySelector('button[aria-label="Remove sam@solace.onl"]')).toBeTruthy();
    type(to, "ext@example.com");
    expect(container.textContent).toContain("Not end-to-end encrypted");
  });
});
