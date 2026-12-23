/** @jest-environment jsdom */
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";
import { toast } from "@workspace/ui/lib/toast";
import { MailSecurityBadge } from "@/components/mail/message-reader/mail-security-badge";

jest.mock("@workspace/ui/lib/toast", () => ({ toast: { info: jest.fn(), error: jest.fn() } }));

jest.mock("lucide-react", () => ({
  Shield: () => <span data-icon="shield" />,
  ShieldCheck: () => <span data-icon="shield-check" />,
  ShieldAlert: () => <span data-icon="shield-alert" />,
  Lock: () => <span data-icon="lock" />,
  Info: () => <span data-icon="info" />,
  KeyRound: () => <span data-icon="key-round" />,
}));

const mockReview = jest
  .fn<(email: string) => Promise<void>>()
  .mockResolvedValue();
jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<typeof import("@workspace/calendar-core")>(
    "@workspace/calendar-core",
  ),
  MAIL_KEY_CONTINUITY_ENABLED: true,
}));
jest.mock("@/lib/mail/mail-trust", () => ({
  reviewMailSenderKey: (...args: Parameters<typeof mockReview>) =>
    mockReview(...args),
}));
jest.mock("@workspace/ui/solace", () => ({
  DropdownPanel: ({ trigger, children }: { trigger: ReactNode; children: ReactNode }) => (
    <div>
      {trigger}
      {children}
    </div>
  ),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it.each([
  ["plain", false],
  ["plain", true],
  ["inline_pgp", true],
  ["pgp_mime", true],
  ["internal_e2ee", true],
] as const)("hides routine %s status with mailbox encryption=%s", (messageState, accountEncryptedAtRest) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MailSecurityBadge
        messageState={messageState}
        accountEncryptedAtRest={accountEncryptedAtRest}
        readState="decrypted"
        signatureVerificationState="not_signed"
      />,
    ),
  );
  expect(container.innerHTML).toBe("");
  act(() => root.unmount());
});

it.each([
  ["inline_pgp", "failed", "not_signed", "Decryption failed"],
  ["inline_pgp", "decrypted", "failed", "PGP encrypted, signature check failed"],
  ["unknown_encrypted", "decrypted", "not_signed", "Encryption unconfirmed"],
] as const)("keeps %s warnings visible: %s / %s", (messageState, readState, signatureVerificationState, label) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MailSecurityBadge
        messageState={messageState}
        accountEncryptedAtRest
        readState={readState}
        signatureVerificationState={signatureVerificationState}
      />,
    ),
  );
  expect(container.textContent).toContain(label);
  act(() => root.unmount());
});

it("opens explicit changed-sender review from the reader notice and does not claim a failed signature matches the old key", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MailSecurityBadge
        messageState="inline_pgp"
        accountEncryptedAtRest
        readState="decrypted"
        signatureVerificationState="failed"
        senderKeyTrustState={{
          kind: "key_changed",
          oldFingerprint: "A".repeat(40),
          newFingerprint: "B".repeat(40),
        }}
        senderEmail="alice@solace.test"
      />,
    ),
  );
  expect(container.textContent).toContain("Signature does not match saved key");
  expect(mockReview).not.toHaveBeenCalled();
  const button = Array.from(container.querySelectorAll("button")).find((item) =>
    item.textContent?.includes("Review sender key"),
  );
  if (!button) throw new Error("Sender review action missing");
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  expect(mockReview).toHaveBeenCalledWith("alice@solace.test");
  expect(toast.info).toHaveBeenCalledWith("Reopen this message to check its sender key again.");
  expect(container.textContent).not.toContain("Reopen this message");
  act(() => root.unmount());
});

it.each([
  {
    readState: "decrypted" as const,
    expected: "",
  },
  { readState: "read_limit" as const, expected: "Reading limit reached" },
  { readState: "pending" as const, expected: "" },
])(
  "renders the MIME reading outcome: $readState",
  ({ readState, expected }) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
      root.render(
        <MailSecurityBadge
          messageState="pgp_mime"
          accountEncryptedAtRest
          readState={readState}
        />,
      ),
    );
    if (expected) expect(container.textContent).toContain(expected);
    else expect(container.innerHTML).toBe("");
    expect(container.textContent).not.toMatch(/\bmay\b/i);
    expect(container.textContent).not.toContain("Decryption failed");
    act(() => root.unmount());
  },
);

it.each([
  ["verified", { kind: "self" }, "PGP encrypted: signed with your local key", "Signature verified", "shield-check"],
  ["verified_previous", { kind: "pinned" }, "PGP encrypted: signature matches previous saved key", "does not prove", "shield"],
  ["verified_previous", { kind: "self" }, "PGP encrypted: signed with your previous local key", "does not prove", "shield"],
  ["attached_key", { kind: "not_applicable" }, "PGP encrypted, signed with an unconfirmed key", "not who owns it", "shield"],
] as const)("shows a %s signature as a quiet notice", (signatureVerificationState, senderKeyTrustState, label, detail, icon) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MailSecurityBadge
        messageState="pgp_mime"
        accountEncryptedAtRest
        readState="decrypted"
        signatureVerificationState={signatureVerificationState}
        senderKeyTrustState={senderKeyTrustState}
      />,
    ),
  );
  expect(container.querySelector(`[data-icon="${icon}"]`)).not.toBeNull();
  expect(container.textContent).toContain(label);
  expect(container.textContent).toContain(detail);
  act(() => root.unmount());
});

it.each([
  ["a Solace sender", { kind: "unpinned" }, "alice@solace.test", null, "shield-alert", "Encrypted, not signed"],
  ["a Solace sender with a saved key", { kind: "pinned" }, "alice@solace.test", null, "shield-alert", "Encrypted, not signed"],
  ["an automatic reply", { kind: "pinned" }, "alice@solace.test", "auto-replied", "key-round", "Automatic message, not signed"],
] as const)("names unsigned mail from %s on the button and explains it", (_name, senderKeyTrustState, email, autoSubmitted, icon, label) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <MailSecurityBadge
        messageState="pgp_mime"
        accountEncryptedAtRest
        readState="decrypted"
        signatureVerificationState="not_signed"
        senderKeyTrustState={senderKeyTrustState}
        message={{ from: [{ email }], to: [{ email: "bob@solace.test" }], "header:Auto-Submitted:asText": autoSubmitted }}
      />,
    ),
  );
  expect(container.querySelector(`button [data-icon="${icon}"]`)).not.toBeNull();
  expect(container.querySelector("button")?.textContent).toBe(label);
  expect(container.textContent).toContain("the sender is not confirmed");
  act(() => root.unmount());
});

it("adds nothing to unsigned outside mail, which is encrypted after receipt", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<MailSecurityBadge messageState="pgp_mime" accountEncryptedAtRest readState="decrypted" signatureVerificationState="not_signed" senderKeyTrustState={{ kind: "not_applicable" }} message={{ from: [{ email: "sam@example.com" }] }} />));
  expect(container.innerHTML).toBe("");
  act(() => root.unmount());
});

it("does not present a first-contact sender as a security warning", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<MailSecurityBadge messageState="pgp_mime" accountEncryptedAtRest readState="decrypted" signatureVerificationState="not_signed" senderKeyTrustState={{ kind: "unpinned" }} />));
  expect(container.innerHTML).toBe("");
  act(() => root.unmount());
});
