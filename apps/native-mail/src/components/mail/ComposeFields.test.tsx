/** @jest-environment jsdom */

import React, { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ComposeFields } from "./ComposeFields";

const mockSpoken = jest.fn();
jest.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: (message: string) => mockSpoken(message) },
  ActivityIndicator: () => null,
  Platform: { OS: "ios" },
  Pressable: ({ children, onPress, accessibilityLabel, disabled }: { children?: ReactNode | ((state: { pressed: boolean }) => ReactNode); onPress?: () => void; accessibilityLabel?: string; disabled?: boolean }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {typeof children === "function" ? children({ pressed: false }) : children}
    </button>
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => <span role={accessibilityRole}>{children}</span>,
  TextInput: ({ value, placeholder, accessibilityLabel }: { value?: string; placeholder?: string; accessibilityLabel?: string }) => (
    <input aria-label={accessibilityLabel} value={value} placeholder={placeholder} readOnly />
  ),
  View: ({ children, accessibilityLabel }: { children?: ReactNode; accessibilityLabel?: string }) => <div aria-label={accessibilityLabel}>{children}</div>,
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }),
}));
jest.mock("@workspace/native-core/components/mail/mail-ui", () => ({
  MAIL_LAYOUT: { hitSize: 44 },
  useMailSkin: () => ({ body: { fontSize: 15 }, meta: {}, field: "synthetic", borderPrimary: "synthetic", textTertiary: "synthetic", textSecondary: "synthetic", pressed: "synthetic" }),
}));
jest.mock("./ComposeRecipientField", () => ({
  ComposeRecipientField: ({ label, value, trailing }: { label: string; value: string; trailing?: ReactNode }) => (
    <div>
      <input aria-label={`${label} recipients`} value={value} readOnly />
      {trailing}
    </div>
  ),
}));

let root: Root;
let container: HTMLDivElement;
const dispatch = jest.fn();

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  dispatch.mockClear();
});

afterEach(() => act(() => root.unmount()));

function render(threadReply: boolean, to = "Maya Chen <maya@example.com>, bo@example.com", lockedTo = threadReply, error: string | null = null, { sending = false, attachments = [] }: Partial<Pick<ComponentProps<typeof ComposeFields>, "sending" | "attachments">> = {}) {
  act(() =>
    root.render(
      <ComposeFields
        to={to}
        cc=""
        bcc=""
        showCcBcc={false}
        dispatch={dispatch}
        mode={threadReply ? "reply" : undefined}
        sourceMessage={null}
        answersMasked={false}
        identities={[]}
        composeContext={{ identityId: "i", fromEmail: "sam@solace.onl", fromName: null, draftsMailboxId: "d", sentMailboxId: null }}
        onChooseIdentity={jest.fn()}
        onSelectIdentity={jest.fn()}
        subject="Re: Plans for Friday"
        threadReply={threadReply}
        lockedTo={lockedTo}
        mailboxLoading={false}
        attachments={attachments}
        sending={sending}
        error={error}
      />,
    ),
  );
}

it("shows a reply's recipients and subject as the thread's own, with Cc and Bcc still open to add", () => {
  render(true);
  expect(container.querySelector('input[aria-label="To recipients"]')).toBeNull();
  expect(container.querySelector('input[aria-label="Subject"]')).toBeNull();
  expect(container.querySelector('[aria-label="To Maya Chen"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="To bo@example.com"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Subject Re: Plans for Friday"]')?.textContent).toBe("Re: Plans for Friday");

  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Show Cc, Bcc, and From"]')?.click());
  expect(dispatch).toHaveBeenCalledWith({ type: "toggleCcBcc" });
});

it("speaks an error a reopened message arrives with, and each one after it", () => {
  mockSpoken.mockClear();
  const fail = (error: string | null) => render(false, "bo@example.com", false, error);
  fail("Offline");
  expect(container.querySelector("[role=alert]")?.textContent).toBe("Offline");
  fail(null);
  expect(container.querySelector("[role=alert]")).toBeNull();
  fail("Offline");
  expect(mockSpoken.mock.calls).toEqual([["Offline"], ["Offline"]]);
});

it("keeps the files of a message that is being sent", () => {
  const attachments = [{ id: "file", name: "plan.pdf", type: "application/pdf", size: 3, bytes: new Uint8Array(3) }];
  const remove = () => container.querySelector<HTMLButtonElement>('button[aria-label="Remove plan.pdf"]');
  render(false, "bo@example.com", false, null, { sending: true, attachments });
  act(() => remove()?.click());
  expect(remove()?.disabled).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
  render(false, "bo@example.com", false, null, { attachments });
  act(() => remove()?.click());
  expect(dispatch).toHaveBeenCalledWith({ type: "detach", id: "file" });
});

it("keeps To editable on a reply that seeded no recipient, so a reply to your own message can still be addressed", () => {
  render(true, "", false);
  expect(container.querySelector('input[aria-label="To recipients"]')).not.toBeNull();
  expect(container.querySelector('input[aria-label="Subject"]')).toBeNull();
});

it("gives a new message editable recipients and a subject row", () => {
  render(false, "");
  expect(container.querySelector('input[aria-label="To recipients"]')).not.toBeNull();
  const subject = container.querySelector<HTMLInputElement>('input[aria-label="Subject"]');
  expect(subject?.placeholder).toBe("What’s it about?");
  expect(container.textContent).toContain("Cc");
  expect(container.textContent).toContain("Bcc");
});

it("shows From, and who sees it, when a reply to a SimpleLogin forward also reaches someone directly", () => {
  const show = (cc: string) =>
    act(() =>
      root.render(
        <ComposeFields
          to="reply+abc@simplelogin.co"
          cc={cc}
          bcc=""
          showCcBcc={false}
          dispatch={dispatch}
          sending={false}
          mode="reply-all"
          sourceMessage={{
            id: "m",
            from: [{ name: "Shop", email: "shop@example.com" }],
            replyTo: [{ email: "reply+abc@simplelogin.co" }],
            to: [{ email: "shop-alias@example.com" }],
            "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
            "header:X-Solace-SimpleLogin:asText": "forward",
            "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "shop-alias@example.com" }],
          }}
          answersMasked={false}
          identities={[{ id: "i", email: "sam@solace.test", name: "Sam" }]}
          composeContext={{ identityId: "i", fromEmail: "sam@solace.test", fromName: "Sam", draftsMailboxId: "d", sentMailboxId: null }}
          onChooseIdentity={jest.fn()}
          onSelectIdentity={jest.fn()}
          subject="Re: Order"
          threadReply={false}
          mailboxLoading={false}
          attachments={[]}
          error={null}
        />,
      ),
    );

  show("");
  expect(container.textContent).toContain("sees this alias, not your address.");
  expect(container.textContent).not.toContain("will see");
  show("ben@example.com");
  expect(container.textContent).toContain("You got this through your alias shop-alias@example.com. ben@example.com will see sam@solace.test.");
  expect(container.querySelector('button[aria-label^="From "]')?.textContent).toContain("sam@solace.test");
});

it("shows From, and why, when the address a message came to can't answer", () => {
  const onChooseIdentity = jest.fn();
  const show = (sourceTo: string, identityId = "i", fromEmail = "sam@solace.test", mode: "reply" | "draft" = "reply", answersMasked = false) =>
    act(() =>
      root.render(
        <ComposeFields
          to="shop@example.com"
          cc=""
          bcc=""
          showCcBcc={false}
          dispatch={dispatch}
          mode={mode}
          sourceMessage={{ id: "m", from: [{ name: "Shop", email: mode === "draft" ? fromEmail : "shop@example.com" }], to: [{ email: sourceTo }] }}
          answersMasked={answersMasked}
          identities={[{ id: "i", email: "sam@solace.test", name: "Sam" }]}
          composeContext={{ identityId, fromEmail, fromName: "Sam", draftsMailboxId: "d", sentMailboxId: null }}
          onChooseIdentity={onChooseIdentity}
          onSelectIdentity={jest.fn()}
          subject="Re: Order"
          threadReply
          lockedTo
          mailboxLoading={false}
          attachments={[]}
          sending={false}
          error={null}
        />,
      ),
    );
  const from = () => container.querySelector<HTMLButtonElement>('button[aria-label^="From "]');

  show("sam@solace.test");
  expect(from()).toBeNull();
  show("sam+shop@solace.test", "i+shop", "sam+shop@solace.test");
  expect(from()?.textContent).toContain("sam+shop@solace.test");
  show("33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test");
  expect(container.textContent).toContain("You got this at a masked address, which can't send. The recipient will see sam@solace.test.");
  act(() => from()?.click());
  expect(onChooseIdentity).toHaveBeenCalledTimes(1);
  show("shop@example.com", "i", "sam@solace.test", "draft");
  expect(from()?.textContent).toContain("sam@solace.test");
  expect(container.textContent).not.toContain("masked address");
  show("shop@example.com", "i", "sam@solace.test", "draft", true);
  expect(container.textContent).toContain("This answers mail you got at a masked address, which can't send. The recipient will see sam@solace.test.");
});
