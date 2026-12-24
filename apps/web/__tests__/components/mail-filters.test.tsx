/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import {
  FOREIGN_MAIL_RULE_TITLE,
  MAIL_FILTERS_OTHER_SCRIPT,
  MAIL_RULES_SERVER_NOTICE,
  SENDER_LISTS_ALLOW_NOTICE,
  SENDER_LISTS_SERVER_NOTICE,
  SENDER_LISTS_TRUST_NOTICE,
  type MailFilterChange,
  type MailFilters,
  type MailRule,
  type SenderListName,
} from "@workspace/calendar-core";

const FOLDERS = [
  { id: "a", name: "Inbox", role: "inbox" },
  { id: "c", name: "Junk Mail", role: "junk" },
  { id: "h", name: "Receipts", role: null },
];
const EMPTY: MailFilters = { blocked: [], allowed: [], rules: [], guards: [], folders: FOLDERS, otherScript: false, state: "s1" };
const RECEIPTS: MailRule = { from: [], to: ["alex+receipts@example.org"], mailingList: null, moveTo: "h", markRead: true };

const mockSave = jest.fn((_change: MailFilterChange, onSaved?: () => void) => onSaved?.());
const mockRemoveSender = jest.fn();
const mockSetSender = jest.fn((_entry: string, _list: SenderListName | null, onSaved?: () => void) => onSaved?.());
const mockRetry = jest.fn();
const mockController = {
  filters: EMPTY as MailFilters | null,
  loadFailed: false,
  retry: mockRetry,
  save: mockSave,
  setSender: mockSetSender,
  removeSender: mockRemoveSender,
  saving: false,
};
jest.mock("@/hooks/use-mail-filters", () => ({ useMailFilters: () => mockController }));
jest.mock("@/hooks/use-unlocked-user-id", () => ({ useUnlockedUserId: () => "u1" }));
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import { MailRulesPanel } from "@/components/mail/mail-rules-panel";
import { SenderListDialog, type SenderListRequest } from "@/components/mail/sender-list-dialog";
import { SenderListsPanel } from "@/components/mail/sender-lists-panel";

let container: HTMLDivElement;
let root: Root;

const connection = null;
const text = () => document.body.textContent ?? "";
const showSenders = () => act(() => root.render(<SenderListsPanel goBack={() => {}} connection={connection} userId="u1" />));
const showRules = () => act(() => root.render(<MailRulesPanel goBack={() => {}} connection={connection} userId="u1" />));
const onClose = jest.fn();
const showDialog = (request: SenderListRequest) =>
  act(() => root.render(<SenderListDialog request={request} connection={connection} onClose={onClose} />));

function button(name: string): HTMLElement {
  const found = Array.from(document.body.querySelectorAll<HTMLElement>("button")).find(
    (element) => (element.getAttribute("aria-label") ?? element.textContent)?.trim() === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}
const hasButton = (name: string) =>
  Array.from(document.body.querySelectorAll("button")).some((element) => element.textContent?.trim() === name);
const click = (element: HTMLElement) => act(async () => element.click());

function field(label: string): HTMLInputElement {
  const found = Array.from(document.body.querySelectorAll("label")).find((element) => element.textContent?.trim() === label);
  const input = found && document.getElementById(found.htmlFor);
  if (!(input instanceof HTMLInputElement)) throw new Error(`No field ${label}`);
  return input;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  jest.clearAllMocks();
  Object.assign(mockController, { filters: EMPTY, loadFailed: false, saving: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("blocked and allowed senders", () => {
  it("says what an entry covers and what the server stores before it is saved", async () => {
    showSenders();
    expect(text()).toContain(SENDER_LISTS_SERVER_NOTICE);
    expect(text()).toContain(SENDER_LISTS_TRUST_NOTICE);
    type(field("Address or domain"), "Shop.test");
    expect(text()).toContain("New mail from everyone at shop.test, subdomains included, goes to Spam");
    await click(button("Add"));
    expect(mockSetSender).toHaveBeenCalledWith("@shop.test", "blocked", expect.any(Function));
    expect(field("Address or domain").value).toBe("");
  });

  it("keeps what was typed when saving fails, and explains an address it can't use", async () => {
    showSenders();
    type(field("Address or domain"), "*@shop.test");
    await click(button("Add"));
    expect(mockSetSender).not.toHaveBeenCalled();
    expect(field("Address or domain").getAttribute("aria-invalid")).toBe("true");
    const errorId = field("Address or domain").getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(errorId)?.textContent).toContain("Use an address like name@example.com");

    mockSetSender.mockImplementationOnce(() => undefined);
    type(field("Address or domain"), "eve@shop.test");
    await click(button("Add"));
    expect(field("Address or domain").value).toBe("eve@shop.test");
  });

  it("removes an entry from its list", async () => {
    mockController.filters = { ...EMPTY, blocked: [{ id: "1", address: "@shop.test" }], allowed: [{ id: "2", address: "eve@shop.test" }] };
    showSenders();
    await click(button("Remove shop.test from blocked"));
    expect(mockRemoveSender).toHaveBeenCalledWith("@shop.test", "blocked");
  });

  it("shows neither lists nor a form while another app's script is active or loading failed", async () => {
    mockController.filters = { ...EMPTY, otherScript: true };
    showSenders();
    expect(text()).toContain(MAIL_FILTERS_OTHER_SCRIPT);
    expect(document.querySelector("input")).toBeNull();

    Object.assign(mockController, { filters: null, loadFailed: true });
    showSenders();
    expect(text()).not.toContain("You haven’t blocked");
    await click(button("Try again"));
    expect(mockRetry).toHaveBeenCalled();
  });
});

describe("block or allow from a message", () => {
  it("names the address first and the domain only when picked", async () => {
    showDialog({ email: "Eve@Shop.test", inSpam: false });
    expect(text()).toContain("New mail from eve@shop.test goes to Spam");
    await click(document.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1] as HTMLInputElement);
    expect(text()).toContain("New mail from everyone at shop.test, subdomains included, goes to Spam");
    await click(button("Block domain"));
    expect(mockSetSender).toHaveBeenCalledWith("@shop.test", "blocked");
    expect(onClose).toHaveBeenCalled();
  });

  it("starts on Allow for mail in Spam and says what allowing leaves alone", async () => {
    showDialog({ email: "eve@shop.test", inSpam: true });
    expect(text()).toContain("stays out of Spam when the sender is verified");
    expect(text()).toContain(SENDER_LISTS_ALLOW_NOTICE);
    await click(button("Block"));
    expect(text()).not.toContain("SimpleLogin");
    await click(button("Allow"));
    await click(button("Allow address"));
    expect(mockSetSender).toHaveBeenCalledWith("eve@shop.test", "allowed");
  });

  it("shows a listed sender's state and offers to take it off the list", async () => {
    mockController.filters = { ...EMPTY, blocked: [{ id: "1", address: "eve@shop.test" }] };
    showDialog({ email: "eve@shop.test", inSpam: true });
    expect(hasButton("Block address")).toBe(false);
    await click(button("Not listed"));
    await click(button("Remove address"));
    expect(mockSetSender).toHaveBeenCalledWith("eve@shop.test", null);
  });
});

it("gives focus back to where the user was before the menu and the dialog", async () => {
  const opener = container.parentElement!.appendChild(document.createElement("button"));
  act(() => root.render(<SenderListDialog request={null} connection={connection} onClose={onClose} />));
  opener.focus();
  await showDialog({ email: "eve@shop.test", inSpam: false });
  expect(document.activeElement).not.toBe(opener);
  onClose.mockImplementationOnce(() => root.render(<SenderListDialog request={null} connection={connection} onClose={onClose} />));
  await click(button("Cancel"));
  for (let turn = 0; turn < 100 && document.activeElement !== opener; turn += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

describe("rules", () => {
  const openRule = (index: number) => click(document.querySelectorAll<HTMLElement>("li > button:first-child")[index] as HTMLElement);
  const rules = [
    { id: "r1", enabled: true, position: 1, rule: RECEIPTS },
    { id: "r2", enabled: true, position: 2, rule: { ...RECEIPTS, moveTo: "gone" } },
    { id: "r3", enabled: false, position: 3, rule: null, foreign: "as listed" },
  ];

  it("shows the order, what each rule does and which one never runs", async () => {
    mockController.filters = { ...EMPTY, rules: [rules[0]!, { ...rules[1]!, rule: { ...RECEIPTS, moveTo: "a" } }, rules[2]!] };
    showRules();
    expect(text()).toContain("Move to Receipts and mark as read");
    expect(text()).toContain("Never runs: rule 1 already takes all of this mail.");
    expect(text()).toContain(FOREIGN_MAIL_RULE_TITLE);
    await click(button("Move rule 2 up"));
    expect(mockSave).toHaveBeenLastCalledWith({ type: "moveRule", id: "r2", to: 0 });
    await click(button("Use rule 1"));
    expect(mockSave).toHaveBeenLastCalledWith({ type: "enableRule", id: "r1", enabled: false });
    await click(button("Delete rule 3"));
    expect(mockSave).toHaveBeenCalledTimes(2);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Delete this rule?");
    expect(dialog?.contains(document.activeElement)).toBe(true);
    // The list is read again while the question is open.
    mockController.filters = { ...EMPTY, rules: [rules[0]!, rules[1]!, { ...rules[2]!, foreign: "changed since" }] };
    showRules();
    await click(button("Delete rule"));
    expect(mockSave).toHaveBeenLastCalledWith({ type: "deleteRule", id: "r3", opened: "as listed" });
  });

  it("creates a rule from addresses and refuses one without an action", async () => {
    showRules();
    await click(button("New rule"));
    expect(text()).toContain(MAIL_RULES_SERVER_NOTICE);
    type(field("Sent to"), "alex+receipts@example.org");
    await click(button("Save"));
    expect(text()).toContain("Choose a folder or turn on Mark as read.");
    expect(mockSave).not.toHaveBeenCalled();
    await click(document.querySelector<HTMLElement>('[role="switch"]') as HTMLElement);
    await click(button("Save"));
    expect(mockSave).toHaveBeenCalledWith({ type: "saveRule", id: null, rule: { ...RECEIPTS, moveTo: null } }, expect.any(Function));
    expect(text()).toContain("No rules yet.");
  });

  it("keeps the form open when the server refuses a rule", async () => {
    mockController.filters = { ...EMPTY, rules: [rules[0]!] };
    mockSave.mockImplementationOnce(() => undefined);
    showRules();
    await openRule(0);
    expect(field("Sent to").value).toBe("alex+receipts@example.org");
    await click(button("Save"));
    expect(mockSave).toHaveBeenCalledWith({ type: "saveRule", id: "r1", rule: RECEIPTS, opened: RECEIPTS }, expect.any(Function));
    expect(field("Sent to").value).toBe("alex+receipts@example.org");
  });

  it("deletes the open rule after asking", async () => {
    mockController.filters = { ...EMPTY, rules: [rules[0]!] };
    showRules();
    await openRule(0);
    await click(button("Delete"));
    await click(button("Keep rule"));
    expect(mockSave).not.toHaveBeenCalled();
    await click(button("Delete"));
    await click(button("Delete rule"));
    expect(mockSave).toHaveBeenCalledWith({ type: "deleteRule", id: "r1", opened: RECEIPTS });
    expect(document.querySelector("form")).toBeNull();
  });

  it("can't delete the open rule while its save is running", async () => {
    mockController.filters = { ...EMPTY, rules: [rules[0]!] };
    mockController.saving = true;
    showRules();
    await openRule(0);
    expect((button("Delete") as HTMLButtonElement).disabled).toBe(true);
    mockController.saving = false;
    showRules();
    expect((button("Delete") as HTMLButtonElement).disabled).toBe(false);
  });

  it("leaves another rule's form open when an earlier save is answered late", async () => {
    mockController.filters = { ...EMPTY, rules: [rules[0]!, { ...rules[1]!, rule: { ...RECEIPTS, to: ["other@example.org"] } }] };
    let answer: (() => void) | undefined;
    mockSave.mockImplementationOnce((_change, onSaved) => { answer = onSaved; });
    showRules();
    await openRule(0);
    await click(button("Save"));
    await click(button("Cancel"));
    await openRule(1);
    type(field("Sent to"), "typed@example.org");
    act(() => answer?.());
    expect(field("Sent to").value).toBe("typed@example.org");
  });

  it("leaves a second new rule's form open when the first one is stored late", async () => {
    mockController.filters = EMPTY;
    let answer: (() => void) | undefined;
    mockSave.mockImplementationOnce((_change, onSaved) => { answer = onSaved; });
    showRules();
    for (const address of ["first@example.org", "second@example.org"]) {
      await click(button("New rule"));
      type(field("Sent to"), address);
      if (address.startsWith("second")) break;
      const markRead = document.querySelector<HTMLElement>('form [role="switch"]');
      if (markRead) await click(markRead);
      await click(button("Save"));
      await click(button("Cancel"));
    }
    expect(answer).toBeDefined();
    act(() => answer?.());
    expect(field("Sent to").value).toBe("second@example.org");
  });

  it("asks for another folder instead of dropping the move when a rule's folder is gone", async () => {
    mockController.filters = { ...EMPTY, rules: [rules[1]!] };
    showRules();
    expect(text()).toContain("Its folder no longer exists");
    await openRule(0);
    expect(text()).toContain("Deleted folder");
    await click(button("Save"));
    expect(mockSave).not.toHaveBeenCalled();
    const folder = document.querySelector('[role="combobox"][aria-invalid="true"]');
    expect(document.getElementById(folder?.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "This folder no longer exists. Choose another one.",
    );
  });
});
