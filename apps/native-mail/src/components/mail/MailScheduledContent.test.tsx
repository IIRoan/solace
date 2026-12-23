/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { activateSessionData, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { MailScheduledContent } from "./MailScheduledContent";

type Query = { data?: unknown; isError?: boolean; refetch?: () => void };
let mockAccount: Query;
let mockRuntime: Query;
let mockSends: { sends: unknown[]; loading: boolean; loadFailed: boolean; reload: () => void; cancelingId?: string | null; cancel?: () => Promise<string> };
const mockToast = jest.fn();
const mockAnnounceCopyInSent = jest.fn();
jest.mock("@/lib/mail/use-mail", () => ({ useMailAccount: () => mockAccount, useMailRuntime: () => mockRuntime }));
jest.mock("@workspace/calendar-client/use-scheduled-mail-sends", () => ({ useScheduledMailSends: () => mockSends }));
jest.mock("@/hooks/use-held-send-toast", () => ({ useCopyInSentToast: () => mockAnnounceCopyInSent }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button type="button" onClick={onRetry}>{title}</button>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { SheetGroup: Box, SheetItem: ({ label, onPress }: { label: string; onPress?: () => void }) => (onPress ? <button type="button" onClick={onPress}>{label}</button> : <p>{label}</p>), SheetMessage: ({ text }: { text: string }) => <p>{text}</p>, SheetScroll: Box, SheetSection: Box };
});

describe("scheduled mail list", () => {
  let root: Root;
  let container: HTMLDivElement;
  const render = () => act(async () => root.render(<MailScheduledContent />));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockAccount = { data: { provisioned: true } };
    mockRuntime = { data: { mailboxes: [], mailServerPolicy: {} } };
    mockSends = { sends: [], loading: false, loadFailed: false, reload: jest.fn() };
    container = document.createElement("div");
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it("is empty only once the mailbox answered", async () => {
    await render();
    expect(container.textContent).toBe("No scheduled mail.");
    mockRuntime = {};
    await render();
    expect(container.textContent).toBe("Loading scheduled mail…");
  });

  it("retries what failed: the list, or the mailbox behind it", async () => {
    mockSends.loadFailed = true;
    await render();
    expect(container.textContent).toBe("Couldn't load scheduled mail");
    await act(async () => container.querySelector("button")?.click());
    expect(mockSends.reload).toHaveBeenCalledTimes(1);

    mockSends = { ...mockSends, loadFailed: false, reload: jest.fn() };
    mockRuntime = { isError: true, refetch: jest.fn() };
    await render();
    await act(async () => container.querySelector("button")?.click());
    expect(mockRuntime.refetch).toHaveBeenCalledTimes(1);
    expect(mockSends.reload).not.toHaveBeenCalled();
  });

  it.each(["canceled", "canceledInSent", "refused"])("says nothing to the next account about a cancel that was %s after the switch", async (outcome) => {
    let answer: (() => void) | undefined;
    mockSends = {
      ...mockSends,
      cancelingId: null,
      sends: [{ submissionId: "held", subject: "Plans", recipients: ["peer@solace.test"], sendAt: "2027-01-05T09:00:00.000Z" }],
      cancel: () => new Promise((resolve, reject) => { answer = () => (outcome === "refused" ? reject(new Error("Offline")) : resolve(outcome)); }),
    };
    activateSessionData("owner");
    await render();
    await act(async () => container.querySelector("button")?.click());
    await closeSessionData();
    activateSessionData("next");
    await act(async () => answer?.());
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockAnnounceCopyInSent).not.toHaveBeenCalled();
    await closeSessionData();
  });
});
