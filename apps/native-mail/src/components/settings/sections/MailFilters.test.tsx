/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  MAIL_FILTERS_LOAD_FAILED,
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
import { MailSenderListView } from "@/components/mail/MailSenderListView";
import { MailRulePage, MailRulesSettingsContent } from "./MailRulesSettingsContent";
import { SenderListsSettingsContent } from "./SenderListsSettingsContent";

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
const mockNavigate = jest.fn();
const mockBack = jest.fn();
const mockAlert = jest.fn();
const mockController = {
  filters: EMPTY as MailFilters | null,
  provisioned: true,
  loadFailed: false,
  retry: mockRetry,
  save: mockSave,
  setSender: mockSetSender,
  removeSender: mockRemoveSender,
  saving: false,
};

type ButtonProps = { label: string; onPress?: () => void; disabled?: boolean };
type ItemProps = ButtonProps & { detail?: string; trailing?: ReactNode; checked?: boolean; accessibilityRole?: string };
type SwitchProps = { label: string; value: boolean; onValueChange: (value: boolean) => void };

jest.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
  StyleSheet: { create: (value: object) => value },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress, accessibilityLabel }: { children?: ReactNode; onPress: () => void; accessibilityLabel: string }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>{children}</button>
  ),
}));
jest.mock("@/hooks/use-mail-filters", () => ({ useMailFilters: () => mockController }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeLightTheme,
  }),
}));
jest.mock("@workspace/native-core/components/ui/Switch", () => ({ Switch: () => null }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button onClick={onRetry}>{title}</button>,
}));
jest.mock("@workspace/native-core/components/settings/SettingsPage", () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useSettingsBack: () => mockBack,
  useSettingsNavigator: () => mockNavigate,
}));
jest.mock("@workspace/native-core/components/sheet/SheetPageStack", () => ({
  SheetSubPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetNavButton", () => ({
  SheetNavButton: ({ label, onPress }: ButtonProps) => <button aria-label={label} onClick={onPress} />,
}));
jest.mock("./MailboxesSettingsContent", () => ({
  IconButton: ({ label, onPress, disabled }: ButtonProps) => (
    <button aria-label={label} disabled={disabled} onClick={onPress} />
  ),
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetScroll: Box,
    SheetGroup: Box,
    SheetSection: ({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) => (
      <section>{title}{children}{footer}</section>
    ),
    SheetMessage: ({ text }: { text: string }) => <p>{text}</p>,
    SheetCenteredState: ({ message }: { message: string }) => <p>{message}</p>,
    SheetTextField: ({ value, onChangeText, accessibilityLabel }: { value: string; onChangeText: (text: string) => void; accessibilityLabel: string }) => (
      <input aria-label={accessibilityLabel} value={value} onChange={(event) => onChangeText(event.target.value)} />
    ),
    SheetItem: ({ label, detail, trailing, checked, onPress, accessibilityRole }: ItemProps) => (
      <div>
        <button aria-label={label} role={accessibilityRole} aria-checked={checked} onClick={onPress} />
        {label} {detail}
        {trailing}
      </div>
    ),
    SheetSwitchItem: ({ label, value, onValueChange }: SwitchProps) => (
      <button aria-label={label} onClick={() => onValueChange(!value)} />
    ),
    SheetButton: ({ label, onPress, disabled }: ButtonProps) => (
      <button aria-label={label} disabled={disabled} onClick={onPress} />
    ),
  };
});

let container: HTMLDivElement;
let root: Root;

const text = () => container.textContent ?? "";
const show = (element: ReactNode) => act(() => root.render(element));

function find<T extends HTMLElement>(name: string): T {
  const found = container.querySelector<T>(`[aria-label="${name}"]`);
  if (!found) throw new Error(`Nothing labelled ${name}`);
  return found;
}
const press = (name: string) => act(async () => find(name).click());

function type(label: string, value: string) {
  const input = find<HTMLInputElement>(label);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  Object.assign(mockController, { filters: EMPTY, loadFailed: false, provisioned: true, saving: false });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

describe("blocked and allowed senders", () => {
  it("says what an entry covers and what the server stores before it is saved", async () => {
    show(<SenderListsSettingsContent />);
    expect(text()).toContain(SENDER_LISTS_SERVER_NOTICE);
    expect(text()).toContain(SENDER_LISTS_TRUST_NOTICE);
    type("Address or domain", "Shop.test");
    expect(text()).toContain("New mail from everyone at shop.test, subdomains included, goes to Spam");
    await press("Allow");
    expect(text()).toContain("stays out of Spam when the sender is verified");
    await press("Add");
    expect(mockSetSender).toHaveBeenCalledWith("@shop.test", "allowed", expect.any(Function));
    expect(find<HTMLInputElement>("Address or domain").value).toBe("");
  });

  it("explains an address it can't use and keeps what was typed when saving fails", async () => {
    show(<SenderListsSettingsContent />);
    type("Address or domain", "*@shop.test");
    await press("Add");
    expect(mockSetSender).not.toHaveBeenCalled();
    expect(text()).toContain("Use an address like name@example.com");
    mockSetSender.mockImplementationOnce(() => undefined);
    type("Address or domain", "eve@shop.test");
    await press("Add");
    expect(find<HTMLInputElement>("Address or domain").value).toBe("eve@shop.test");
  });

  it("removes an entry", async () => {
    mockController.filters = { ...EMPTY, blocked: [{ id: "1", address: "@shop.test" }] };
    show(<SenderListsSettingsContent />);
    await press("Remove shop.test from blocked");
    expect(mockRemoveSender).toHaveBeenCalledWith("@shop.test", "blocked");
  });

  it("never passes a failed load or another app's script off as empty lists", async () => {
    mockController.filters = { ...EMPTY, otherScript: true };
    show(<SenderListsSettingsContent />);
    expect(text()).toBe(MAIL_FILTERS_OTHER_SCRIPT);
    Object.assign(mockController, { filters: null, loadFailed: true });
    show(<SenderListsSettingsContent key="failed" />);
    expect(text()).toBe(MAIL_FILTERS_LOAD_FAILED);
    await act(async () => container.querySelector("button")?.click());
    expect(mockRetry).toHaveBeenCalled();
  });

  it("says loading failed, not that the mailbox is being set up, when the account couldn't be read", () => {
    Object.assign(mockController, { filters: null, loadFailed: true, provisioned: false });
    show(<SenderListsSettingsContent />);
    expect(text()).toBe(MAIL_FILTERS_LOAD_FAILED);
  });
});

describe("block or allow from a message", () => {
  const onClose = jest.fn();
  const view = (inSpam: boolean) => (
    <MailSenderListView address="Eve@Shop.test" inSpam={inSpam} onBack={mockBack} onClose={onClose} />
  );

  it("keeps the way back to the message's actions while there is nothing to choose", async () => {
    mockController.filters = { ...EMPTY, otherScript: true };
    show(view(false));
    expect(text()).toBe(MAIL_FILTERS_OTHER_SCRIPT);
    await press("Actions");
    expect(mockBack).toHaveBeenCalled();
  });

  it("names the address first and the domain only when picked", async () => {
    show(view(false));
    expect(text()).toContain("New mail from eve@shop.test goes to Spam");
    await press("Everyone at shop.test");
    await press("Block domain");
    expect(mockSetSender).toHaveBeenCalledWith("@shop.test", "blocked");
    expect(onClose).toHaveBeenCalled();
  });

  it("starts on Allow for mail in Spam and takes a listed sender off its list", async () => {
    show(view(true));
    expect(text()).toContain(SENDER_LISTS_ALLOW_NOTICE);
    await press("Block");
    expect(text()).not.toContain("SimpleLogin");
    await press("Allow");
    await press("Allow address");
    expect(mockSetSender).toHaveBeenLastCalledWith("eve@shop.test", "allowed");

    mockController.filters = { ...EMPTY, allowed: [{ id: "1", address: "eve@shop.test" }] };
    show(<div>{view(true)}</div>);
    expect(container.querySelector('[aria-label="Allow address"]')).toBeNull();
    await press("Not listed");
    await press("Remove address");
    expect(mockSetSender).toHaveBeenLastCalledWith("eve@shop.test", null);
  });
});

describe("rules", () => {
  it("shows the order, reorders, turns off and deletes after asking", async () => {
    mockController.filters = {
      ...EMPTY,
      rules: [
        { id: "r1", enabled: true, position: 1, rule: RECEIPTS },
        { id: "r2", enabled: true, position: 2, rule: { ...RECEIPTS, moveTo: "a" } },
        { id: "r3", enabled: true, position: 3, rule: null, foreign: "as listed" },
      ],
    };
    show(<MailRulesSettingsContent />);
    expect(text()).toContain("Move to Receipts and mark as read");
    expect(text()).toContain("Never runs: rule 1 already takes all of this mail.");
    expect(find<HTMLButtonElement>("Move rule 1 up").disabled).toBe(true);
    await press("Move rule 2 up");
    expect(mockSave).toHaveBeenLastCalledWith({ type: "moveRule", id: "r2", to: 0 });
    await press("Use rule 1");
    expect(mockSave).toHaveBeenLastCalledWith({ type: "enableRule", id: "r1", enabled: false });
    await press("Delete rule 3");
    expect(mockSave).toHaveBeenCalledTimes(2);
    const buttons = mockAlert.mock.calls[0]?.[2] as { style: string; onPress?: () => void }[];
    act(() => buttons.find(({ style }) => style === "destructive")?.onPress?.());
    expect(mockSave).toHaveBeenLastCalledWith({ type: "deleteRule", id: "r3", opened: "as listed" });
    await press("New rule");
    expect(mockNavigate).toHaveBeenCalledWith("rule-new");
  });

  it("creates a rule with a mailbox id, and never offers Spam as a folder", async () => {
    show(<MailRulePage pageId="rule-new" />);
    expect(text()).toContain(MAIL_RULES_SERVER_NOTICE);
    expect(container.querySelector('[aria-label="Spam"]')).toBeNull();
    type("Sent to", "alex+receipts@example.org");
    await press("Save rule");
    expect(mockSave).not.toHaveBeenCalled();
    expect(text()).toContain("Choose a folder or turn on Mark as read.");
    await press("Receipts");
    await press("Mark as read");
    await press("Save rule");
    expect(mockSave).toHaveBeenCalledWith({ type: "saveRule", id: null, rule: RECEIPTS }, expect.any(Function));
    expect(mockBack).toHaveBeenCalled();
  });

  it("edits the stored rule and stays open when the server refuses it", async () => {
    mockController.filters = { ...EMPTY, rules: [{ id: "r1", enabled: true, position: 1, rule: RECEIPTS }] };
    mockSave.mockImplementationOnce(() => undefined);
    show(<MailRulePage pageId="rule-edit:r1" />);
    expect(find<HTMLInputElement>("Sent to").value).toBe("alex+receipts@example.org");
    await press("Save rule");
    expect(mockSave).toHaveBeenCalledWith({ type: "saveRule", id: "r1", rule: RECEIPTS, opened: RECEIPTS }, expect.any(Function));
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("keeps the form as it was opened when another device changes or deletes the rule meanwhile", async () => {
    const stored = (rule: MailRule) => ({ ...EMPTY, rules: [{ id: "r1", enabled: true, position: 1, rule }] });
    mockController.filters = stored(RECEIPTS);
    show(<MailRulePage pageId="rule-edit:r1" />);
    for (const theirs of [stored({ ...RECEIPTS, markRead: false }), { ...stored(RECEIPTS), rules: [] }]) {
      mockController.filters = theirs;
      show(<MailRulePage pageId="rule-edit:r1" />);
      await press("Save rule");
      expect(mockSave).toHaveBeenLastCalledWith({ type: "saveRule", id: "r1", rule: RECEIPTS, opened: RECEIPTS }, expect.any(Function));
      await press("Delete rule");
      const buttons = mockAlert.mock.lastCall?.[2] as { style: string; onPress?: () => void }[];
      act(() => buttons.find(({ style }) => style === "destructive")?.onPress?.());
      expect(mockSave).toHaveBeenLastCalledWith({ type: "deleteRule", id: "r1", opened: RECEIPTS });
    }
  });

  it("can't delete the rule while its save is running", () => {
    mockController.filters = { ...EMPTY, rules: [{ id: "r1", enabled: true, position: 1, rule: RECEIPTS }] };
    for (const saving of [true, false]) {
      mockController.saving = saving;
      show(<MailRulePage key={String(saving)} pageId="rule-edit:r1" />);
      expect(find<HTMLButtonElement>("Delete rule").disabled).toBe(saving);
    }
  });

  it("asks for another folder when a rule's folder is gone", async () => {
    mockController.filters = { ...EMPTY, rules: [{ id: "r1", enabled: true, position: 1, rule: { ...RECEIPTS, moveTo: "zz" } }] };
    show(<MailRulePage pageId="rule-edit:r1" />);
    expect(find("Deleted folder").getAttribute("aria-checked")).toBe("true");
    await press("Save rule");
    expect(mockSave).not.toHaveBeenCalled();
    expect(text()).toContain("This folder no longer exists. Choose another one.");
  });

  it("doesn't go back again when its save is answered after the user left", async () => {
    let answer: (() => void) | undefined;
    mockSave.mockImplementationOnce((_change, onSaved) => { answer = onSaved; });
    mockController.filters = { ...EMPTY, rules: [{ id: "r1", enabled: true, position: 1, rule: RECEIPTS }] };
    show(<MailRulePage pageId="rule-edit:r1" />);
    await press("Save rule");
    show(<MailRulesSettingsContent />);
    act(() => answer?.());
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("says so when the rule was deleted on another device", () => {
    show(<MailRulePage pageId="rule-edit:gone" />);
    expect(text()).toBe("This rule was deleted.");
  });
});
