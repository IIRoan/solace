/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EARLIER_VERSION, EarlierVersionSentError, getMailSendAttemptStore, JmapHttpStatusError, MailServerError, refusedRecipientsNotice, reportReachability, resolveMailServerPolicy, UNKNOWN_SUBMISSION, UNKNOWN_SUBMISSION_WITHOUT_DRAFT, UntrustedMailDomainError } from "@workspace/calendar-core";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import { MAIL_LIST_SETTINGS_STORAGE_KEY } from "@/lib/mail/mail-settings-storage";
import { readMailSync } from "@/lib/mail/mail-sync";

let mockComposeAttachmentFiles: File[] = [];
let mockQuickReplyFiles: File[] = [];
let mockAuthNavigationPending = false;
const mockUseIsMobile = jest.fn(() => false);
const mockUseSmoothRouter =
  jest.fn<typeof import("@/hooks/use-smooth-router").useSmoothRouter>();
const mockNextRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  forward: jest.fn(),
  prefetch: jest.fn(),
  refresh: jest.fn(),
};

jest.mock("next/navigation", () => ({
  useRouter: () => mockNextRouter,
  usePathname: () => globalThis.window.location.pathname,
  useSearchParams: () => new URLSearchParams(globalThis.window.location.search),
}));

jest.mock("@/lib/auth-navigation", () => ({
  completeAuthNavigation: jest.fn(),
  isAuthNavigationPending: () => mockAuthNavigationPending,
  beginAuthNavigation: (href: string) => {
    if (mockAuthNavigationPending) return null;
    mockAuthNavigationPending = true;
    return () => mockCompleteAuthNavigation(href);
  },
}));

// jsdom does not implement matchMedia
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: jest.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  }),
}));

jest.mock("sonner", () => ({
  toast: Object.assign(jest.fn(), {
    error: jest.fn(), loading: jest.fn(),
    dismiss: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/components/ui/dropdown-menu", () => {
  const Passthrough = ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  );
  const PassthroughAsButton = ({ children, asChild, ...props }: any) =>
    asChild ? children : <button {...props}>{children}</button>;
  return {
    DropdownMenu: Passthrough,
    DropdownMenuContent: Passthrough,
    DropdownMenuItem: PassthroughAsButton,
    DropdownMenuTrigger: PassthroughAsButton,
  };
});

jest.mock("@workspace/ui/components/ui", () => ({
  PageLoadingOverlay: ({ isLoading }: { isLoading?: boolean }) =>
    isLoading ? <div>Loading…</div> : null,
  AppLoadingState: ({ text }: { text?: string }) => (
    <div>{text ?? "Loading..."}</div>
  ),
}));

jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    disabled,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button onClick={onClick} disabled={disabled} {...rest}>
      {children}
    </button>
  ),
}));

jest.mock("@workspace/ui/hooks", () => ({
  useIsMobile: () => mockUseIsMobile(),
  usePrefersReducedMotion: () => true,
  usePaintedValue: jest.requireActual<typeof import("@workspace/ui/hooks")>(
    "@workspace/ui/hooks",
  ).usePaintedValue,
}));

jest.mock("@workspace/ui/components/ui/app-skeletons", () => ({
  DashboardSkeleton: () => <div>Loading…</div>,
}));

jest.mock("lucide-react", () => {
  const Icon = () => null;
  const named: Record<string, () => null> = {
    ArrowLeft: Icon,
    ChevronDown: Icon,
    ChevronRight: Icon,
    Circle: Icon,
    Ellipsis: Icon,
    Filter: Icon,
    Inbox: Icon,
    Loader2: Icon,
    Lock: Icon,
    MailOpen: Icon,
    MailPlus: Icon,
    Menu: Icon,
    Paperclip: Icon,
    Pencil: Icon,
    Plus: Icon,
    RefreshCcw: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    Search: Icon,
    Send: Icon,
    ShieldCheck: Icon,
    Star: Icon,
    Trash2: Icon,
    UserRoundPlus: Icon,
    X: Icon,
  };
  return new Proxy(named, {
    get: (target, prop) =>
      typeof prop === "string" ? (target[prop] ?? Icon) : Icon,
  });
});

jest.mock("@workspace/ui/components/ui/input", () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
}));

jest.mock("@workspace/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children, asChild }: any) =>
    asChild ? children : <span>{children}</span>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  SimpleTooltip: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

jest.mock("@/components/mail/mail-filter-picker", () => ({
  MailFilterPicker: () => null,
}));

jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: {
    getConfig: jest.fn(),
    getAccountStatus: jest.fn(),
    bootstrapAccountMailbox: jest.fn(),
    getAccountVaultBackup: jest.fn(),
    getRecipientKey: jest.fn(),
    upsertAccountVaultBackup: jest.fn(),
  },
}));

const mockE2eeSession = { unlocked: true, listeners: new Set<() => void>() };
let mockActiveE2eeSession: { userId: string; accountKey: object } = {
  userId: "user-1",
  accountKey: {},
};
jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () =>
    mockE2eeSession.unlocked ? mockActiveE2eeSession : null,
  hasActiveE2eeSession: () => mockE2eeSession.unlocked,
  subscribeActiveE2eeSession: (listener: () => void) => {
    mockE2eeSession.listeners.add(listener);
    return () => mockE2eeSession.listeners.delete(listener);
  },
}));

jest.mock("@/hooks/use-recent-contacts", () => ({
  useRecentContacts: () => ({
    recentContacts: { version: 1 as const, contacts: [] },
    suggestions: [
      { email: "carol@solace.onl", displayName: "Carol Diaz", lastUsedAt: "2026-05-06T21:10:00.000Z", useCount: 3, contexts: [] },
    ],
    recordUsage: jest.fn(),
    isLoading: false,
  }),
}));

jest.mock("@/hooks/use-mail-realtime", () => ({
  useMailRealtime: jest.fn(),
}));

jest.mock("@/lib/mail/mail-sync", () => ({
  ...jest.requireActual<typeof import("@/lib/mail/mail-sync")>("@/lib/mail/mail-sync"),
  readMailSync: jest.fn(),
}));

jest.mock("@/lib/mail/mailbox-name-cipher", () => ({
  getMailboxNameCipher: async () => ({ open: async () => "Receipts", seal: async () => "enc1.sealed" }),
}));

jest.mock("@/hooks/use-compose-draft-autosave", () => ({
  useComposeDraftAutosave: jest.fn(),
}));

jest.mock("@/lib/e2ee-password-cache", () => ({
  clearAuthPasswords: jest.fn(),
  clearLegacyRememberedPassword: jest.fn(),
}));

jest.mock("@/lib/mail/vault-secret", () => ({
  generateVaultSecret: () => "sealed-secret",
  wrapVaultSecret: async (secret: string) => `wrapped:${secret}`,
  unwrapVaultSecret: async (wrapped: string) =>
    mockE2eeSession.unlocked && typeof wrapped === "string"
      ? wrapped.replace(/^wrapped:/, "")
      : null,
}));

jest.mock("@/lib/mail/vault-crypto", () => ({
  createEncryptedMailVault: jest.fn(),
  unlockEncryptedMailVault: jest.fn(),
  unlockEncryptedMailVaultWithDerivedKey: jest.fn(),
}));

const nothing = { records: [], destroyed: [] };

const mockJmapClient = {
  discoverSession: jest.fn<() => Promise<any>>(),
  bootstrapMailboxState: jest.fn<() => Promise<any>>(),
  getAccountSettings: jest.fn<() => Promise<any>>(),
  getStalwartPolicySingletons: jest.fn<() => Promise<any>>(),
  getMailboxes: jest.fn<() => Promise<any>>(),
  getMailboxMessages:
    jest.fn<
      (
        ...args: Parameters<StalwartJmapClient["getMailboxMessages"]>
      ) => Promise<unknown>
    >(),
  getMailboxMessagesAfter: jest.fn<StalwartJmapClient["getMailboxMessagesAfter"]>(),
  getMessagesByIds:
    jest.fn<
      (...args: Parameters<StalwartJmapClient["getMessagesByIds"]>) => Promise<any>
    >(),
  getMailboxMessageFlags:
    jest.fn<
      (...args: Parameters<StalwartJmapClient["getMailboxMessageFlags"]>) => Promise<any>
    >(),
  getThreadMessages: jest.fn<(session: unknown, threadId: string) => Promise<any>>(),
  getIdentities: jest.fn<() => Promise<any>>(),
  sendMessage:
    jest.fn<
      (
        ...args: Parameters<StalwartJmapClient["sendMessage"]>
      ) => ReturnType<StalwartJmapClient["sendMessage"]>
    >()
    .mockResolvedValue({ emailId: "sent", threadId: null, submissionId: "submission" }),
  uploadPreparedAttachment:
    jest.fn<StalwartJmapClient["uploadPreparedAttachment"]>(),
  uploadTextBlob: jest
    .fn<() => Promise<any>>()
    .mockResolvedValue({ blobId: "sealed-blob", size: 64, type: "text/plain" }),
  markAsRead: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  markAsUnread: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  toggleFlagged: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  createMailbox: jest.fn<() => Promise<any>>(),
  deleteMailbox: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  updateMailboxSortOrders: jest
    .fn<() => Promise<any>>()
    .mockResolvedValue(undefined),
  getBlobAsText: jest.fn<(session: unknown, blobId: string) => Promise<any>>(),
  downloadBlob: jest.fn<() => Promise<Blob>>(),
  moveMessages: jest.fn<StalwartJmapClient["moveMessages"]>().mockImplementation(async (_session, ids) => ({
    origins: ids.map((id) => ({ id, mailboxIds: { "inbox-1": true } })),
    moved: ids,
    refused: [],
    error: null,
  })),
  restoreMessageMailboxes: jest.fn<StalwartJmapClient["restoreMessageMailboxes"]>().mockResolvedValue([]),
  destroyMessagesIn: jest.fn<StalwartJmapClient["destroyMessagesIn"]>().mockResolvedValue([]),
  ensureArchiveMailbox: jest.fn<StalwartJmapClient["ensureArchiveMailbox"]>(),
  bulkMarkAsUnread: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  bulkMarkAsRead: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  ensureEncryptOnAppendDisabled: jest
    .fn<() => Promise<any>>()
    .mockResolvedValue(undefined),
  setMailServerPolicy: jest.fn(),
  syncMailServerPolicy: jest.fn<() => Promise<any>>(),
  findScheduledCopy: jest.fn<StalwartJmapClient["findScheduledCopy"]>(),
  cancelHeldSubmission: jest.fn<StalwartJmapClient["cancelHeldSubmission"]>(),
  clearCachedSession: jest.fn(),
  probeReachability: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  searchMailboxMessages: jest
    .fn<
      (
        ...args: Parameters<StalwartJmapClient["searchMailboxMessages"]>
      ) => Promise<unknown>
    >()
    .mockResolvedValue({
      messages: [],
      total: 0,
    }),
  searchMailboxMessagesWithFilter: jest
    .fn<() => Promise<any>>()
    .mockResolvedValue({
      messages: [],
      total: 0,
    }),
};

jest.mock("@/lib/mail/jmap-client", () => ({
  StalwartJmapClient: jest.fn(() => mockJmapClient),
  getPrimaryMailAccountId: jest.fn(
    (session: {
      primaryAccounts?: Record<string, string>;
      accounts?: Record<string, unknown>;
    }) =>
      session.primaryAccounts?.["urn:ietf:params:jmap:mail"] ??
      Object.keys(session.accounts ?? {})[0] ??
      null,
  ),
}));

const mockReviewSigner = jest.fn<() => Promise<boolean>>();
const mockVerificationContext = { publicKeyArmored: "public-key-armored", fingerprint: "ABCD1234EF567890", ownerUserId: "user-1", ownAddresses: ["alice@solace.onl"], hasPreviousKeys: false };
// Key continuity is covered by __tests__/lib/mail-trust.test.ts; here every directory key is the saved one.
jest.mock("@/lib/mail/mail-trust", () => {
  const { mailDemoApiService } = jest.requireMock<typeof import("@/lib/mail/api-service")>("@/lib/mail/api-service");
  const lifecycle = jest.requireActual<typeof import("@/lib/mail/mail-trust-lifecycle")>("@/lib/mail/mail-trust-lifecycle");
  const published = async (email: string) => (await mailDemoApiService.getRecipientKey(email)).publicKeyArmored;
  return {
    mailTrustReviewBridge: lifecycle.mailTrustReviewBridge,
    cancelMailTrustReview: lifecycle.cancelMailTrustReview,
    configureMailTrustQueryClient: () => () => undefined,
    resealSavedMailKeys: async () => undefined,
    holdsOlderKeys: () => false,
    resolveTrustedMailRecipient: published,
    hasExternalMailSigner: async (email: string) => email === "known@example.test",
    inspectExternalMailSender: async () => mockReviewSigner.mock.calls.length
      ? { senderPublicKeyArmored: "approved", senderKeyTrustState: { kind: "pinned" } }
      : { reviewAttachedKey: mockReviewSigner, senderKeyTrustState: { kind: "not_applicable" } },
    inspectPinnedMailSender: async (email: string) => ({ senderPublicKeyArmored: await published(email), senderKeyTrustState: { kind: "pinned" } }),
    reviewMailSenderKey: async () => undefined,
    hasSavedMailKey: async () => false,
  };
});
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    getVerificationContext: jest.fn(),
    isVerificationContextCurrent: jest.fn(),
    generateKeyPair: jest.fn(),
    loadVault: jest.fn(),
    encryptForRecipients: jest.fn(),
    decryptMessage: jest.fn(),
    clear: jest.fn(),
    warm: jest.fn(),
  },
}));

jest.mock("@/components/mail/mail-command-palette", () => ({
  MailCommandPalette: () => null,
}));

jest.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({
    settings: { timeFormat: "24h" },
    updateSettings: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/components/layout", () => ({
  LogoMark: () => null,
  ConnectionCard: () => null,
  WorkspaceHeader: ({
    primaryAction,
    onLogout,
  }: {
    primaryAction?: { label: string; onClick: () => void };
    onLogout: () => void;
  }) => (
    <header>
      Mail and Calendar
      {primaryAction ? <button onClick={primaryAction.onClick} aria-label={primaryAction.label} /> : null}
      <button onClick={onLogout} aria-label="Sign out">
        Sign out
      </button>
    </header>
  ),
}));

jest.mock("@/components/workspace/next-event-card", () => ({
  NextEventCard: () => null,
}));

jest.mock("@/components/mail/mailbox-menu", () => ({
  MailboxMenu: ({
    trigger,
    mailboxes,
    onSelectMailbox,
  }: {
    trigger: React.ReactNode;
    mailboxes: { id: string; name: string }[];
    onSelectMailbox: (id: string) => void;
  }) => (
    <nav>
      {trigger}
      {mailboxes.map((m) => (
        <button key={m.id} onClick={() => onSelectMailbox(m.id)}>
          {m.name}
        </button>
      ))}
    </nav>
  ),
}));

const mockPaneRenders = { list: 0, reader: 0 };

jest.mock("@/components/mail/message-list", () => ({
  MessageList: ({
    messages,
    decryptedFiles,
    onSelect,
    onToggleFlagged,
    onMarkAsRead,
    onMarkAsUnread,
    onDelete,
    onArchive,
    hasMore,
    loadMoreFailed,
    onLoadMore,
    senderListActionFor,
  }: {
    messages: {
      id: string;
      subject?: string;
      keywords?: Record<string, boolean>;
    }[];
    decryptedFiles?: ReadonlyMap<string, boolean>;
    senderListActionFor?: (message: { id: string }) => (() => void) | undefined;
    onSelect?: (id: string) => void;
    onToggleFlagged?: (id: string) => void;
    onMarkAsRead?: (id: string) => void;
    onMarkAsUnread?: (id: string) => void;
    onDelete?: (id: string) => void;
    onArchive?: (ids: string[]) => void;
    hasMore?: boolean;
    loadMoreFailed?: boolean;
    onLoadMore?: () => void;
  }) => {
    mockPaneRenders.list += 1;
    return messages.length === 0 && !hasMore ? (
      <p>No messages</p>
    ) : (
      <ul>
        {hasMore ? <li><button type="button" aria-label="Load more" data-failed={loadMoreFailed} onClick={onLoadMore} /></li> : null}
        {messages.map((m) => (
          <li
            key={m.id}
            data-message-row={m.id}
            data-unread={m.keywords?.$seen ? "false" : "true"}
            data-file={decryptedFiles?.get(m.id) ?? false}
            data-starred={m.keywords?.$flagged ? "true" : "false"}
          >
            <button type="button" onClick={() => onSelect?.(m.id)}>
              {m.subject}
            </button>
            <button
              type="button"
              aria-label={`Toggle star ${m.id}`}
              onClick={() => onToggleFlagged?.(m.id)}
            />
            <button
              type="button"
              aria-label={`Mark read ${m.id}`}
              onClick={() => onMarkAsRead?.(m.id)}
            />
            <button
              type="button"
              aria-label={`Mark unread ${m.id}`}
              onClick={() => onMarkAsUnread?.(m.id)}
            />
            <button
              type="button"
              aria-label={`Archive ${m.id}`}
              onClick={() => onArchive?.([m.id])}
            />
            <button
              type="button"
              aria-label={`Trash ${m.id}`}
              onClick={() => onDelete?.(m.id)}
            />
            {senderListActionFor?.(m) ? (
              <button type="button" aria-label={`Block or allow ${m.id}`} onClick={senderListActionFor(m)} />
            ) : null}
          </li>
        ))}
      </ul>
    );
  },
}));

jest.mock("@/components/mail/sender-list-dialog", () => ({
  SenderListDialog: ({ request }: { request: unknown }) => <output data-sender-request={JSON.stringify(request)} />,
}));

jest.mock("@/components/mail/message-reader", () => ({
  MessageReader: ({
    message,
    readState,
    signatureVerificationState,
    senderKeyTrustState,
    plaintext,
    decryptedHtml,
    attachments,
    onReviewSigner,
    onRetryBody,
    onToggleFlagged,
    conversationMessages = [],
    onSelectConversationMessage,
    onDelete,
    onReply,
    onReplyAll,
    onForward,
    onSendReply,
    onClose,
    onPreviewAttachment,
    loading,
  }: any) => {
    mockPaneRenders.reader += 1;
    return message ? (
      <div data-mail-read-state={readState} data-conversation-loading={loading?.conversation ? "" : undefined}>
        <output data-html={decryptedHtml ?? undefined} data-files={(attachments ?? message.attachments)?.map((file: any) => `${file.name}:${file.blobId}:${file.shownInline ? "shown" : file.unlisted ? "part" : file.content ? "read" : "file"}`).join()} data-signature={signatureVerificationState} data-trust={senderKeyTrustState?.kind}>{plaintext}</output>
        {onRetryBody ? <button type="button" onClick={onRetryBody}>Load body again</button> : null}
        <button type="button" onClick={onToggleFlagged}>Star message</button>
        <button type="button" aria-label="Trash open message" onClick={onDelete} />
        {onReviewSigner ? <button type="button" onClick={onReviewSigner}>Review key</button> : null}
        <button type="button" aria-label="Close message" onClick={onClose} />
        <div>{message.subject}</div>
        <button type="button" aria-label="Preview image" onClick={() => onPreviewAttachment?.({ name: "synthetic.png", type: "image/png", content: new TextEncoder().encode("GIF89a") })}>
          Preview image
        </button>
        <button type="button" aria-label="Preview other file" onClick={() => onPreviewAttachment?.({ name: "photo.png", type: "image/svg+xml", content: "<svg xmlns='http://www.w3.org/2000/svg'/>" })}>
          Preview other file
        </button>
        <ul data-testid="conversation-strip">
          {conversationMessages.map((entry: any) => (
            <li key={entry.id}>
              {entry.from?.[0]?.email ?? "unknown"}|{entry.subject ?? ""}|
              {entry.bodyValues?.text?.value ?? ""}
              <button type="button" aria-label={`Pick ${entry.id}`} onClick={() => onSelectConversationMessage?.(entry.id)} />
            </li>
          ))}
        </ul>
        <button type="button" aria-label="Reply" onClick={onReply}>
          Reply
        </button>
        <button type="button" aria-label="Reply all" onClick={onReplyAll}>
          Reply all
        </button>
        <button type="button" aria-label="Forward" onClick={onForward} />
        <button
          type="button"
          onClick={() => void Promise.resolve(onSendReply?.("Thanks!", mockQuickReplyFiles)).catch(() => undefined)}
        >
          Send reply
        </button>
      </div>
    ) : null;
  },
}));

jest.mock("@/components/mail/attachment-preview-dialog", () => ({
  AttachmentPreviewDialog: ({ preview, onOpenChange }: {
    preview: { name: string } | null;
    onOpenChange: (open: boolean) => void;
  }) => preview ? <div data-testid="attachment-preview">{preview.name}<button type="button" aria-label="Close attachment preview" onClick={() => onOpenChange(false)} /></div> : null,
}));

jest.mock("@/components/mail/compose-dialog", () => {
  const {
    useMailCompose,
    useMailComposeChrome,
  } = require("@/components/mail/mail-compose-context");

  function ComposeFields({
    onSend,
    onExpand,
  }: {
    onSend: () => Promise<void>;
    onExpand?: () => void;
  }) {
    const {
      composeTo,
      composeSubject,
      composeBody,
      setComposeTo,
      setComposeSubject,
      setComposeBody,
      setComposeAttachments,
    } = useMailCompose();

    return (
      <div>
        <input
          placeholder="Recipient"
          value={composeTo}
          onChange={(e: any) => setComposeTo(e.target.value)}
        />
        <input
          placeholder="Subject"
          value={composeSubject}
          onChange={(e: any) => setComposeSubject(e.target.value)}
        />
        <textarea
          value={composeBody}
          onChange={(e: any) => setComposeBody(e.target.value)}
        />
        {onExpand ? <button onClick={onExpand}>Expand compose</button> : null}
        <button
          onClick={() => setComposeAttachments(mockComposeAttachmentFiles)}
        >
          Attach fixture
        </button>
        <button onClick={() => void onSend()}>Send message</button>
      </div>
    );
  }

  return {
    ComposeForm: ({ onSend }: any) => {
      const { isFullCompose } = useMailComposeChrome();
      return isFullCompose ? <ComposeFields onSend={onSend} /> : null;
    },
    ComposeDialog: ({ onSend, onExpand }: any) => {
      const { isComposeOpen } = useMailComposeChrome();
      return isComposeOpen ? (
        <ComposeFields onSend={onSend} onExpand={onExpand} />
      ) : null;
    },
  };
});

jest.mock("@/hooks/use-smooth-router", () => ({
  useSmoothRouter: () => mockUseSmoothRouter(),
}));

import { registerAccountKeyRing } from "@workspace/e2ee";
import * as outgoingStore from "@/lib/mail/web-outgoing-store";
import { MailApp } from "@/components/mail/mail-app";
import { getComposeCloseActionsRef, getMailComposeBridge } from "@/components/mail/mail-compose-bridge";
import { RouteTransitionProvider } from "@/components/route-transition-provider";
import { completeAuthNavigation } from "@/lib/auth-navigation";
import { authSessionDataFixture } from "@/__tests__/mocks/auth-session";
import { authClient, useSession } from "@/lib/auth-client";
import { clearAuthPasswords } from "@/lib/e2ee-password-cache";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import { createAttachmentBlobLoader } from "@/lib/mail/mail-app-helpers";
import { clearMailOpenPrefetch } from "@/lib/mail/mail-open-prefetch";
import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
} from "@/lib/mail/vault-crypto";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";
import { toast } from "sonner";

const mockToast = jest.mocked(toast);
const mockReadMailSync = jest.mocked(readMailSync);
const mockUseSession = jest.mocked(useSession);
const mockGetSession = jest.mocked<
  (...args: Parameters<typeof authClient.getSession>) => Promise<unknown>
>(authClient.getSession);
const mockSignOut = jest.mocked<
  (...args: Parameters<typeof authClient.signOut>) => Promise<unknown>
>(authClient.signOut);
const mockCompleteAuthNavigation = jest.mocked(completeAuthNavigation);
const mockClearAuthPasswords = jest.mocked(clearAuthPasswords);
const mockApi = jest.mocked(mailDemoApiService);
const mockCreateEncryptedMailVault = jest.mocked(createEncryptedMailVault);
const mockUnlockEncryptedMailVault = jest.mocked(unlockEncryptedMailVault);
const mockWorkerClient = jest.mocked(mailCryptoWorkerClient);
const mockToastError = jest.mocked(toast.error);

const mockMailOAuthConfig = {
  mailTokenEndpoint: "https://api.solace.test/api/mail/oauth/access-token",
};

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function setInputValue(input: HTMLInputElement, value: string) {
  act(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    );

    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openMailboxSearch() {
  const searchInput = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search messages"]',
  );
  expect(searchInput).not.toBeNull();
  await act(async () => {
    searchInput!.focus();
  });
  return searchInput!;
}

async function resetMailVaultDatabase() {
  if (typeof indexedDB === "undefined") {
    return;
  }

  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("solace-mail");

    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

async function waitForExpectation(
  assertion: () => void,
  timeoutMs: number = 1500,
) {
  const startedAt = Date.now();

  const retry = async (): Promise<void> => {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() - startedAt >= timeoutMs) {
        throw error;
      }

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      return retry();
    }
  };

  return retry();
}

describe("MailApp", () => {
  it.each(["shortcut", "reader action"])(
    "%s seeds reply-all Cc through the actual controller and compose bridge",
    async (source) => {
      const message = {
        id: "reply-all-message",
        subject: "Group plans",
        from: [{ email: "bob@solace.onl" }],
        replyTo: [{ email: "reply@solace.onl" }],
        to: [{ email: "alice@solace.onl" }, { email: "cara@solace.onl" }],
        cc: [{ email: "dan@solace.onl" }, { email: "cara@solace.onl" }],
        receivedAt: "2026-11-10T10:00:00Z",
        textBody: [{ partId: "text" }],
        bodyValues: { text: { value: "Original group message" } },
      };
      mockJmapClient.getMailboxMessages.mockResolvedValue({
        messages: [message],
        total: 1,
      });
      mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
      mockJmapClient.getThreadMessages.mockResolvedValue([message]);
      await renderApp();
      await waitForExpectation(() =>
        expect(container.textContent).toContain("Group plans"),
      );
      await act(async () => {
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.textContent === "Group plans")
          ?.click();
      });
      await waitForExpectation(() =>
        expect(container.querySelector('[aria-label="Reply"]')).not.toBeNull(),
      );
      await act(async () => {
        if (source === "shortcut")
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "R", bubbles: true }),
          );
        else
          container
            .querySelector<HTMLButtonElement>('[aria-label="Reply all"]')
            ?.click();
      });
      await waitForExpectation(() => {
        expect(getMailComposeBridge()?.getDraft()).toMatchObject({
          to: "reply@solace.onl",
          cc: "cara@solace.onl, dan@solace.onl",
          bcc: "",
          composeMode: "reply",
        });
      });
      const quote = getMailComposeBridge()?.getDraft().body;
      await act(async () => getMailComposeBridge()?.clearCompose());
      await act(async () =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "r", bubbles: true }),
        ),
      );
      expect(getMailComposeBridge()?.getDraft()).toMatchObject({
        to: "reply@solace.onl",
        cc: "",
        body: quote,
      });
    },
  );

  beforeEach(async () => {
    mockAuthNavigationPending = false;
    mockComposeAttachmentFiles = [];
    mockQuickReplyFiles = [];
    clearMailOpenPrefetch();
    await resetMailVaultDatabase();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    mockToast.mockReset();
    mockToastError.mockReset();
    mockUseIsMobile.mockReturnValue(false);
    mockUseSmoothRouter.mockReset();
    mockUseSmoothRouter.mockReturnValue({
      ...mockNextRouter,
      startRouteTransition: jest.fn(),
      finishRouteTransition: jest.fn(),
      isRouteTransitionActive: false,
    });
    mockSignOut.mockReset();
    mockCompleteAuthNavigation.mockReset();
    mockCompleteAuthNavigation.mockImplementation(() => {
      // Stop a broken passive-effect loop before it can hang the test runner.
      if (mockCompleteAuthNavigation.mock.calls.length > 3) {
        throw new Error(
          "Mail auth navigation repeated before the page could unload",
        );
      }
    });
    localStorage.removeItem("mail:composeSettings");
    localStorage.removeItem(MAIL_LIST_SETTINGS_STORAGE_KEY);

    const sessionPayload = {
      data: {
        user: {
          id: "user-1",
          email: "alice@solace.onl",
          name: "Alice Example",
        },
      },
      isPending: false,
    } as const;
    mockUseSession.mockReturnValue(sessionPayload as any);
    mockGetSession.mockResolvedValue(sessionPayload as any);
    mockE2eeSession.unlocked = true;
    mockActiveE2eeSession.userId = "user-1";
    mockActiveE2eeSession.accountKey = {};
    registerAccountKeyRing(mockActiveE2eeSession.accountKey as CryptoKey, []);
    mockClearAuthPasswords.mockReset();

    mockApi.getConfig.mockResolvedValue({
      defaultDomain: "solace.onl",
      discoveryBaseUrl: "http://192.168.2.213:8080",
      signupEnabled: true,
      oauth: mockMailOAuthConfig,
    });
    mockApi.getAccountStatus.mockResolvedValue({
      email: "alice@solace.onl",
      displayName: "Alice Example",
      provisioned: true,
      mailboxApproved: true,
    });
    mockApi.getRecipientKey.mockResolvedValue({
      email: "bob@solace.onl",
      publicKeyArmored: "bob-public-key",
      fingerprint: "FACECAFE12345678",
      source: "internal",
      trust: "verified",
    });
    mockReadMailSync.mockReset().mockResolvedValue({ states: { email: "e1", mailbox: "m1" }, changes: { email: nothing, mailbox: nothing } });
    mockWorkerClient.generateKeyPair.mockResolvedValue({
      publicKeyArmored: "public-key-armored",
      privateKeyArmored: "private-key-armored",
      fingerprint: "ABCD1234EF567890",
    });
    mockCreateEncryptedMailVault.mockResolvedValue({
      encryptedVaultB64: "vault-b64",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "salt-b64",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
    });
    mockApi.bootstrapAccountMailbox.mockResolvedValue({
      email: "alice@solace.onl",
      displayName: "Alice Example",
      stalwartAccountId: "acct-1",
      stalwartPublicKeyId: "pk-1",
      fingerprint: "ABCD1234EF567890",
      encryptionAtRestEnabled: true,
    });

    mockApi.getAccountVaultBackup.mockResolvedValue({
      email: "alice@solace.onl",
      vaultVersion: 1,
      encryptedVaultB64: "vault-b64",
      wrappedSecret: "wrapped:sealed-secret",
      wrapAlgorithm: "e2ee-account-key-v1",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "salt-b64",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
    });
    mockUnlockEncryptedMailVault.mockResolvedValue({
      userId: "user-1",
      email: "alice@solace.onl",
      publicKeyArmored: "public-key-armored",
      publicKeyFingerprint: "ABCD1234EF567890",
      encryptedPrivateKeyArmored: "private-key-armored",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "salt-b64",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
      vaultVersion: 1,
      createdAt: "2026-05-06T21:00:00.000Z",
    });
    mockWorkerClient.decryptMessage.mockReset();
    mockJmapClient.getBlobAsText.mockReset();
    mockWorkerClient.getVerificationContext.mockReturnValue(mockVerificationContext);
    mockWorkerClient.isVerificationContextCurrent.mockReturnValue(true);
    mockJmapClient.uploadPreparedAttachment.mockReset();
    mockJmapClient.uploadPreparedAttachment.mockImplementation(
      async (_session, attachment) => ({
        blobId: "plain-attachment",
        name: attachment.filename,
        type: attachment.contentType,
        size: attachment.size,
      }),
    );
    mockWorkerClient.loadVault.mockResolvedValue({
      fingerprint: "ABCD1234EF567890",
    });
    mockWorkerClient.encryptForRecipients.mockResolvedValue({
      armoredMessage:
        "-----BEGIN PGP MESSAGE-----\nVersion: OpenPGP\n\nciphertext\n-----END PGP MESSAGE-----",
    });
    mockJmapClient.discoverSession.mockResolvedValue({
      accounts: { b: { name: "alice@solace.onl" } },
      primaryAccounts: { "urn:ietf:params:jmap:mail": "b" },
      apiUrl: "http://192.168.2.213:8080/jmap/",
    });
    mockJmapClient.bootstrapMailboxState.mockResolvedValue({
      accountSettings: {
        encryptionAtRest: {
          "@type": "Enabled",
          publicKey: "synthetic-key",
          headerProtection: "none",
          encryptOnAppend: false,
          allowSpamTraining: false,
        },
      },
      emailSettings: null,
      jmapSettings: null,
      mailboxes: [
        { id: "inbox-1", name: "Inbox", role: "inbox" },
        { id: "drafts-1", name: "Drafts", role: "drafts" },
        { id: "junk-1", name: "Junk Mail", role: "junk" },
        { id: "trash-1", name: "Trash", role: "trash" },
        { id: "sent-1", name: "Sent Items", role: "sent" },
      ],
      identities: [{ id: "identity-1", email: "alice@solace.onl" }],
    });
    mockJmapClient.getAccountSettings.mockResolvedValue({
      encryptionAtRest: {
        "@type": "Enabled",
        publicKey: "synthetic-key",
        headerProtection: "none",
        encryptOnAppend: false,
        allowSpamTraining: false,
      },
    });
    mockJmapClient.getStalwartPolicySingletons.mockResolvedValue({
      emailSettings: null,
      jmapSettings: null,
    });
    mockJmapClient.syncMailServerPolicy.mockResolvedValue(null);
    mockJmapClient.getMailboxes.mockResolvedValue([
      { id: "inbox-1", name: "Inbox", role: "inbox" },
      { id: "drafts-1", name: "Drafts", role: "drafts" },
      { id: "junk-1", name: "Junk Mail", role: "junk" },
      { id: "trash-1", name: "Trash", role: "trash" },
      { id: "sent-1", name: "Sent Items", role: "sent" },
    ]);
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-1",
          subject: "Encrypted hello",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          preview: "Hello Alice",
        },
      ],
      total: 1,
    });
    mockJmapClient.getMessagesByIds.mockImplementation(
      async (...args: unknown[]) => {
        const ids = args[1] as string[];
        return ids.map((id) => ({
          id,
          subject: "Encrypted hello",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello Alice" } },
        }));
      },
    );
    mockJmapClient.getThreadMessages.mockResolvedValue([
      {
        id: "mail-1",
        subject: "Encrypted hello",
        from: [{ email: "bob@solace.onl", name: "Bob" }],
        receivedAt: "2026-05-06T21:10:00.000Z",
        textBody: [{ partId: "text" }],
        bodyValues: { text: { value: "Hello Alice" } },
      },
    ]);
    mockJmapClient.getIdentities.mockResolvedValue([
      { id: "identity-1", email: "alice@solace.onl" },
    ]);
    mockJmapClient.searchMailboxMessages.mockResolvedValue({
      messages: [],
      total: 0,
    });
    mockJmapClient.searchMailboxMessagesWithFilter.mockResolvedValue({
      messages: [],
      total: 0,
    });
  });

  afterEach(async () => {
    clearMailOpenPrefetch();
    act(() => {
      root.unmount();
    });
    container.remove();
    window.history.replaceState(null, "", "/");
    await resetMailVaultDatabase();
    jest.clearAllMocks();
  });

  async function renderApp(withRouteTransitions = false, strict = false) {
    await act(async () => {
      const app = (
        <QueryClientProvider client={queryClient}>
          <MailApp />
        </QueryClientProvider>
      );
      const content = withRouteTransitions ? (
        <RouteTransitionProvider>{app}</RouteTransitionProvider>
      ) : (
        app
      );
      root.render(
        strict ? <React.StrictMode>{content}</React.StrictMode> : content,
      );
      await Promise.resolve();
    });
  }

  function clickButton(label: string) {
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === label,
    );
    if (!button) throw new Error(`Missing ${label}`);
    return act(async () => button.click());
  }

  function enableRealRouteTransitions() {
    const { useSmoothRouter } = jest.requireActual<
      typeof import("@/hooks/use-smooth-router")
    >("@/hooks/use-smooth-router");
    mockUseSmoothRouter.mockImplementation(useSmoothRouter);
  }

  function setMailSession(
    data: typeof authSessionDataFixture | null,
    isPending = false,
  ) {
    mockUseSession.mockReturnValue({
      data,
      isPending,
      isRefetching: false,
      error: null,
      refetch: jest.fn(() => Promise.resolve()),
    });
  }

  it.each([
    { outcome: "decrypted", error: null, missingPayload: false },
    {
      outcome: "read_limit",
      error: "Mail MIME exceeds its structural limit.",
      missingPayload: false,
    },
    { outcome: "failed", error: "Invalid ciphertext", missingPayload: false },
    { outcome: "failed", error: null, missingPayload: true },
  ])("passes the actual MIME reader outcome to the popup: $outcome ($missingPayload)", async ({ outcome, error, missingPayload }) => {
    const message = {
      id: "mime-message",
      subject: "Encrypted MIME message",
      from: [{ email: "bob@solace.onl" }],
      receivedAt: "2026-11-13T10:00:00Z",
      bodyValues: {},
      bodyStructure: {
        type: "multipart/encrypted",
        subParts: [
          { type: "application/pgp-encrypted" },
          {
            type: "application/octet-stream",
            blobId: missingPayload ? undefined : "ciphertext",
          },
        ],
      },
    };
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [message],
      total: 1,
    });
    mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
    mockJmapClient.getThreadMessages.mockResolvedValue([message]);
    mockJmapClient.getBlobAsText.mockResolvedValue("synthetic ciphertext");
    if (error) {
      mockWorkerClient.decryptMessage.mockRejectedValue(new Error(error));
    } else {
      mockWorkerClient.decryptMessage.mockResolvedValue({
        plaintext: "Decrypted MIME body",
        hasVerifiedSignature: false,
        signatureVerificationState: "not_signed",
      });
    }
    await renderApp();
    await waitForExpectation(() =>
      expect(container.textContent).toContain(message.subject),
    );
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === message.subject)
        ?.click();
    });
    await waitForExpectation(() =>
      expect(
        container.querySelector("[data-mail-read-state]")?.getAttribute("data-mail-read-state"),
      ).toBe(outcome),
    );
    if (outcome === "decrypted") {
      expect(queryClient.getQueryData(mailQueryKeys.decryptedPreview(message.id))).toMatchObject({
        text: "Decrypted MIME body",
      });
    }
    if (!missingPayload) {
      expect(mockJmapClient.getBlobAsText).toHaveBeenCalledTimes(1);
      expect(mockWorkerClient.decryptMessage).toHaveBeenCalledTimes(1);
    }
  });

  it("reads an encrypted text that didn't download again, and never quotes the mail opened before it", async () => {
    const encrypted = (id: string, subject: string, email: string) => ({
      id,
      threadId: `thread-${id}`,
      subject,
      from: [{ email }],
      receivedAt: "2026-11-13T10:00:00Z",
      bodyValues: {},
      bodyStructure: {
        type: "multipart/encrypted",
        subParts: [
          { type: "application/pgp-encrypted" },
          { type: "application/octet-stream", blobId: `blob-${id}` },
        ],
      },
    });
    const messages = [encrypted("first", "First mail", "bob@solace.onl"), encrypted("second", "Second mail", "carol@solace.onl")];
    mockJmapClient.getMailboxMessages.mockResolvedValue({ messages, total: 2 });
    mockJmapClient.getMessagesByIds.mockImplementation(async (_session: unknown, ids: string[]) =>
      messages.filter(({ id }) => ids.includes(id)),
    );
    mockJmapClient.getThreadMessages.mockImplementation(async (_session: unknown, threadId: string) =>
      messages.filter((message) => message.threadId === threadId),
    );
    mockWorkerClient.decryptMessage.mockImplementation(async ({ armoredMessage }: { armoredMessage: string }) => ({
      plaintext: `Text of ${armoredMessage}`,
      hasVerifiedSignature: false,
      signatureVerificationState: "not_signed",
    }));
    let offline = false;
    mockJmapClient.getBlobAsText.mockImplementation(async (_session: unknown, blobId: string) => {
      if (offline) throw new TypeError("fetch failed");
      return blobId;
    });
    const shown = () => container.querySelector("output[data-signature]")?.textContent;
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Second mail"));
    await clickButton("First mail");
    await waitForExpectation(() => expect(shown()).toBe("Text of blob-first"));

    offline = true;
    await clickButton("Second mail");
    await waitForExpectation(() => expect(container.textContent).toContain("Load body again"));
    expect(shown()).toBe("");
    await clickButton("Reply");
    await waitForExpectation(() => expect(container.querySelector("textarea")).not.toBeNull());
    expect(container.querySelector("textarea")?.value).not.toContain("blob-first");

    offline = false;
    await clickButton("Load body again");
    await waitForExpectation(() => expect(shown()).toBe("Text of blob-second"));
    expect(container.textContent).not.toContain("Load body again");
  });

  it("quotes an encrypted HTML-only mail in a quick reply and marks its file in the list once opened", async () => {
    const message = {
      id: "html-mail",
      subject: "HTML only",
      from: [{ email: "bob@solace.onl" }],
      to: [{ email: "alice@solace.onl" }],
      receivedAt: "2026-11-13T10:00:00Z",
      bodyValues: {},
      bodyStructure: { type: "multipart/encrypted", subParts: [{ type: "application/pgp-encrypted" }, { type: "application/octet-stream", blobId: "ciphertext" }] },
    };
    mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [message], total: 1 });
    mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
    mockJmapClient.getThreadMessages.mockResolvedValue([message]);
    mockJmapClient.getBlobAsText.mockResolvedValue("synthetic ciphertext");
    mockWorkerClient.decryptMessage.mockResolvedValue({
      plaintext: null,
      html: "<p>Lunch <b>today</b>?</p>",
      attachments: [{ filename: "menu.jpeg", mimeType: "image/jpeg", content: new Uint8Array([1]) }],
      hasVerifiedSignature: false,
      signatureVerificationState: "not_signed",
    });
    await renderApp();
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === label);
    const row = () => container.querySelector('[data-message-row="html-mail"]');
    await waitForExpectation(() => expect(row()?.getAttribute("data-file")).toBe("false"));
    await act(async () => button(message.subject)?.click());
    await waitForExpectation(() => expect(row()?.getAttribute("data-file")).toBe("true"));
    await act(async () => button("Send reply")?.click());
    await waitForExpectation(() => expect(mockWorkerClient.encryptForRecipients).toHaveBeenCalled());
    expect(JSON.stringify(mockWorkerClient.encryptForRecipients.mock.calls)).toContain("Lunch today?");
  });

  it.each([true, false])("distinguishes an oversized signed message from a known sender's unsigned mail (signed=%s)", async (signed) => {
    const message = {
      id: "plain-mail", subject: "Known sender", from: [{ email: "known@example.test" }],
      receivedAt: "2026-11-13T10:00:00Z", blobId: "original", size: 10 * 1024 * 1024,
      bodyValues: { t: { value: "Mailbox preview" } }, textBody: [{ partId: "t" }],
      attachments: signed ? [{ type: "application/pgp-signature" }] : [],
    };
    mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [message], total: 1 });
    mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
    mockJmapClient.getThreadMessages.mockResolvedValue([message]);
    await renderApp();
    const button = () => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === message.subject);
    await waitForExpectation(() => expect(button()).toBeDefined());
    await act(async () => button()?.click());
    await waitForExpectation(() => expect(container.querySelector('[data-mail-read-state="decrypted"]')).not.toBeNull());
    const output = container.querySelector("output[data-signature]");
    expect(output?.getAttribute("data-signature")).toBe(signed ? "unverified" : "not_signed");
    expect(output?.getAttribute("data-trust")).toBe(signed ? null : "pinned");
    expect(output?.textContent).toBe("Mailbox preview");
    expect(mockJmapClient.getBlobAsText).not.toHaveBeenCalled();
  });

  describe("unencrypted mail as the server decoded it", () => {
    const text = "Caf\u00e9";
    const invite = { blobId: "ics", name: "invite.ics", type: "text/calendar" };
    const pdf = { blobId: "pdf", name: "route.pdf", type: "application/pdf" };
    const logo = { blobId: "logo", cid: "logo", name: "logo.gif", type: "image/gif" };
    const open = async (extra: object) => {
      const message = {
        id: "readable", subject: "Readable", from: [{ email: "known@example.test" }],
        receivedAt: "2026-11-13T10:00:00Z", blobId: "original", size: 1024,
        bodyValues: { t: { value: text }, h: { value: `<p>${text}</p><img src="cid:logo">` } },
        textBody: [{ partId: "t", type: "text/plain" }], htmlBody: [{ partId: "h", type: "text/html" }],
        ...extra,
      };
      mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [message], total: 1 });
      mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
      mockJmapClient.getThreadMessages.mockResolvedValue([message]);
      await renderApp();
      const button = () => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === message.subject);
      await waitForExpectation(() => expect(button()).toBeDefined());
      await act(async () => button()?.click());
      const output = () => container.querySelector<HTMLElement>("output[data-signature]");
      await waitForExpectation(() => expect(output()?.dataset.trust).toBe("pinned"));
      return output;
    };

    it("lists an invitation beside the mail's other files and its placed pictures", async () => {
      mockJmapClient.getBlobAsText.mockResolvedValue("BEGIN:VCALENDAR");
      mockJmapClient.downloadBlob.mockResolvedValue(Object.assign(new Blob(), { arrayBuffer: async () => new TextEncoder().encode("GIF89a").buffer }));
      const output = await open({
        attachments: [pdf, invite, logo],
        bodyStructure: { type: "multipart/mixed", subParts: [{ blobId: "part", type: "text/calendar" }] },
      });
      await waitForExpectation(() =>
        expect(output()?.dataset.files).toBe("route.pdf:pdf:file,invite.ics:ics:read,logo.gif:logo:shown,invite.ics:part:part"),
      );
      expect(output()?.dataset.html).toBe(`<p>${text}</p><img src="data:image/gif;base64,R0lGODlh">`);
      expect(output()?.textContent).toBe(text);
      expect(mockWorkerClient.decryptMessage).not.toHaveBeenCalled();
      expect(mockJmapClient.getBlobAsText).not.toHaveBeenCalledWith(expect.anything(), "original");
    });

    it("forwards the mail's files along with it, and names one that did not load", async () => {
      mockJmapClient.getBlobAsText.mockResolvedValue("BEGIN:VCALENDAR");
      mockJmapClient.downloadBlob.mockImplementation(async (...args: unknown[]) => {
        if (args[1] === "map") throw new Error("offline");
        return Object.assign(new Blob(["%PDF-1.7"]), { arrayBuffer: async () => new TextEncoder().encode("GIF89a").buffer });
      });
      const output = await open({ attachments: [pdf, logo, { blobId: "map", name: "map.png", type: "image/png" }] });
      await waitForExpectation(() => expect(output()?.dataset.files).toContain("logo.gif:logo:shown"));
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Forward"]')?.click());

      await waitForExpectation(() => expect(getMailComposeBridge()?.getDraft().attachments).toHaveLength(1));
      const draft = getMailComposeBridge()?.getDraft();
      expect(draft).toMatchObject({ composeMode: "forward", subject: "Fwd: Readable" });
      expect(draft?.attachments[0]).toMatchObject({ name: "route.pdf", type: "application/pdf", size: 8 });
      expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('"map.png"'), expect.anything());
    });

    it("still names a saved sender when the original cannot be read, and lists what it has", async () => {
      mockJmapClient.getBlobAsText.mockRejectedValue(new Error("Unavailable"));
      const output = await open({ attachments: [pdf, invite, { blobId: "key", name: "key.asc", type: "application/pgp-keys" }] });
      expect(output()?.dataset).toMatchObject({ signature: "not_signed", files: "route.pdf:pdf:file,invite.ics:ics:file,key.asc:key:file" });
      expect(output()?.textContent).toBe(text);
    });
  });

  it.each([false, true])("checks original signed mail and rechecks after approval (blob unavailable=%s)", async (offline) => {
    const message = {
      id: "signed-message",
      blobId: "original",
      size: 1024,
      subject: "Signed outside message",
      from: [{ email: "sender@example.test" }],
      receivedAt: "2026-11-13T10:00:00Z",
      bodyValues: { t: { value: "Mailbox preview" } },
      textBody: [{ partId: "t" }],
      bodyStructure: {
        type: "multipart/signed",
        subParts: [{ type: "text/plain" }, { type: "application/pgp-signature" }],
      },
    };
    mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [message], total: 1 });
    mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
    mockJmapClient.getThreadMessages.mockResolvedValue([message]);
    mockReviewSigner.mockReset().mockResolvedValue(true);
    if (offline) mockJmapClient.getBlobAsText.mockRejectedValue(new Error("Unavailable"));
    else mockJmapClient.getBlobAsText.mockResolvedValue("Original signed source");
    mockWorkerClient.decryptMessage.mockImplementation(async ({ senderPublicKeyArmored }) =>
      senderPublicKeyArmored === "approved"
        ? { plaintext: "Signed text", signatureVerificationState: "verified", hasVerifiedSignature: true }
        : {
            plaintext: "Signed text",
            signatureVerificationState: "attached_key",
            hasVerifiedSignature: false,
            attachedSenderKey: { publicKeyArmored: "approved", fingerprint: "A".repeat(40) },
          },
    );
    await renderApp();
    const button = (text: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === text);
    await waitForExpectation(() => expect(button(message.subject)).toBeDefined());
    await act(async () => button(message.subject)?.click());
    const output = () => container.querySelector("output[data-signature]");
    await waitForExpectation(() => expect(output()?.getAttribute("data-signature")).toBe(offline ? "unverified" : "attached_key"));
    expect(mockReviewSigner).not.toHaveBeenCalled();
    if (offline) {
      expect(output()?.textContent).toBe("Mailbox preview");
      expect(button("Review key")).toBeUndefined();
      return;
    }
    expect(output()?.textContent).toBe("Signed text");
    expect(mockWorkerClient.decryptMessage).toHaveBeenCalledWith(
      expect.objectContaining({ rawMime: "Original signed source", senderEmail: "sender@example.test" }),
    );
    await act(async () => button("Review key")?.click());
    await waitForExpectation(() => expect(output()?.getAttribute("data-signature")).toBe("verified"));
    expect(mockReviewSigner).toHaveBeenCalledTimes(1);
    expect(button("Review key")).toBeUndefined();
  });

  it("releases each replaced, closed and unmounted attachment URL once in Strict Mode", async () => {
    const previousCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const previousRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    let nextUrlId = 0;
    const create = jest.fn((_file: Blob) => `blob:synthetic-${++nextUrlId}`);
    const revoke = jest.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
    // jsdom has no Blob.arrayBuffer.
    Object.defineProperty(Blob.prototype, "arrayBuffer", {
      configurable: true,
      value(this: Blob) {
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsArrayBuffer(this);
        });
      },
    });
    const click = async (label: string) => {
      const target = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      if (!target) throw new Error(`Missing ${label}`);
      await act(async () => target.click());
    };
    try {
      await renderApp(false, true);
      await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
      const message = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Encrypted hello");
      if (!message) throw new Error("Missing message");
      await act(async () => message.click());
      await click("Preview image");
      await waitForExpectation(() =>
        expect(container.querySelector('[data-testid="attachment-preview"]')?.textContent).toContain("synthetic.png"),
      );
      expect(revoke).not.toHaveBeenCalled();
      expect(create.mock.calls.map(([file]) => file.type)).toEqual(["image/gif"]);
      await click("Preview other file");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(create).toHaveBeenCalledTimes(1);
      await click("Preview image");
      await waitForExpectation(() => expect(revoke.mock.calls).toEqual([["blob:synthetic-1"]]));
      await click("Close attachment preview");
      expect(revoke.mock.calls).toEqual([["blob:synthetic-1"], ["blob:synthetic-2"]]);
      await click("Preview image");
      await waitForExpectation(() => expect(create).toHaveBeenCalledTimes(3));
      await act(async () => root.render(<div />));
      expect(revoke.mock.calls).toEqual([["blob:synthetic-1"], ["blob:synthetic-2"], ["blob:synthetic-3"]]);
    } finally {
      await act(async () => root.render(<div />));
      Reflect.deleteProperty(Blob.prototype, "arrayBuffer");
      if (previousCreate) Object.defineProperty(URL, "createObjectURL", previousCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
      if (previousRevoke) Object.defineProperty(URL, "revokeObjectURL", previousRevoke);
      else Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("redirects Mail once when the session disappears with the real router and Strict Mode", async () => {
    enableRealRouteTransitions();
    window.history.replaceState(null, "", "/mail?mbox=inbox");
    await renderApp(true, true);
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    setMailSession(null);
    await renderApp(true, true);
    expect(mockCompleteAuthNavigation.mock.calls).toEqual([
      ["/login?next=%2Fmail%3Fmbox%3Dinbox"],
    ]);
    await renderApp(true, true);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("waits for Mail auth to resolve before redirecting and preserves the mailbox URL", async () => {
    enableRealRouteTransitions();
    window.history.replaceState(null, "", "/mail?mbox=drafts");
    setMailSession(null, true);
    await renderApp(true);
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    setMailSession(null);
    await renderApp(true);
    expect(mockCompleteAuthNavigation.mock.calls).toEqual([
      ["/login?next=%2Fmail%3Fmbox%3Ddrafts"],
    ]);
  });

  it("completes Mail logout and clears the mailbox without restarting auth navigation", async () => {
    enableRealRouteTransitions();
    window.history.replaceState(null, "", "/mail?mbox=inbox");
    mockSignOut.mockResolvedValue({ data: { success: true }, error: null });
    await renderApp(true, true);
    await waitForExpectation(() =>
      expect(
        container.querySelector('button[aria-label="Sign out"]'),
      ).not.toBeNull(),
    );
    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Sign out"]',
    );
    if (!button) throw new Error("Missing sign-out button");

    await act(async () => {
      button.click();
      await Promise.resolve();
      setMailSession(null);
    });
    await renderApp(true, true);

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    await waitForExpectation(() =>
      expect(mockClearAuthPasswords).toHaveBeenCalledTimes(1),
    );
    expect(mockWorkerClient.clear).toHaveBeenCalled();
    expect(mockCompleteAuthNavigation.mock.calls).toEqual([["/"]]);
    expect(container.textContent).not.toContain("Encrypted hello");

    await renderApp(true, true);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("asks before signing out while a reply is still being sent", async () => {
    mockJmapClient.sendMessage.mockReturnValueOnce(new Promise(() => {}));
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    await clickButton("Encrypted hello");
    await waitForExpectation(() => expect(container.textContent).toContain("Send reply"));
    await clickButton("Send reply");

    await clickButton("Sign out");

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Sign out?");
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("auto-provisions and opens the mailbox on first visit", async () => {
    mockApi.getAccountStatus.mockResolvedValueOnce({
      email: "alice@solace.onl",
      displayName: "Alice Example",
      provisioned: false,
      mailboxApproved: true,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(mockWorkerClient.generateKeyPair).toHaveBeenCalledWith({
        name: "Alice Example",
        email: "alice@solace.onl",
        privateKeyPassphrase: "sealed-secret",

      });
    });
    expect(mockCreateEncryptedMailVault).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "alice@solace.onl",
        publicKeyArmored: "public-key-armored",
        encryptedPrivateKeyArmored: "private-key-armored",
      }),
      "sealed-secret",
    );
    expect(mockApi.bootstrapAccountMailbox).toHaveBeenCalledWith({
      publicKeyArmored: "public-key-armored",
      fingerprint: "ABCD1234EF567890",
      algorithm: "openpgp",
      createdAt: expect.any(String),
      vaultVersion: 3,
      encryptedVaultB64: "vault-b64",
      wrappedSecret: "wrapped:sealed-secret",
      wrapAlgorithm: "e2ee-account-key-v2",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "salt-b64",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
    });
    expect(
      mockApi.bootstrapAccountMailbox.mock.calls[0]?.[0],
    ).not.toHaveProperty("password");
    expect(mockApi.bootstrapAccountMailbox).toHaveBeenCalledTimes(1);
    expect(mockApi.getAccountVaultBackup).toHaveBeenCalled();
    expect(mockUnlockEncryptedMailVault).toHaveBeenCalledWith(
      "vault-b64",
      "sealed-secret",
      {
        saltB64: "salt-b64",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
      expect.any(Function),
    );
    expect(container.textContent).toContain("Encrypted hello");
  });

  it("retries a transient auto-provision failure without surfacing a mailbox error", async () => {
    mockApi.getAccountStatus.mockResolvedValueOnce({
      email: "alice@solace.onl",
      displayName: "Alice Example",
      provisioned: false,
      mailboxApproved: true,
    });
    mockApi.bootstrapAccountMailbox
      .mockRejectedValueOnce({
        statusCode: 500,
        message: "Mail API request failed with status 500.",
      })
      .mockResolvedValueOnce({
        email: "alice@solace.onl",
        displayName: "Alice Example",
        stalwartAccountId: "acct-1",
        stalwartPublicKeyId: "pk-1",
        fingerprint: "ABCD1234EF567890",
        encryptionAtRestEnabled: true,
      });

    await renderApp();
    await waitForExpectation(() => {
      expect(mockApi.bootstrapAccountMailbox).toHaveBeenCalledTimes(2);
    });
    await waitForExpectation(() => {
      expect(mockApi.getAccountVaultBackup).toHaveBeenCalled();
      expect(container.textContent).toContain("Encrypted hello");
    });
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("provisions a mailbox on first visit without any password", async () => {
    mockApi.getAccountStatus.mockResolvedValueOnce({
      email: "alice@solace.onl",
      displayName: "Alice Example",
      provisioned: false,
      mailboxApproved: true,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(mockApi.bootstrapAccountMailbox).toHaveBeenCalled();
    });
    const payload = mockApi.bootstrapAccountMailbox.mock
      .calls[0]?.[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("password");
    expect(payload.wrappedSecret).toBe("wrapped:sealed-secret");
    expect(container.textContent).not.toContain("One-time mailbox migration");
  });

  it("keeps Mail closed and says why when the server names a mail domain Solace doesn't use", async () => {
    mockApi.getConfig.mockRejectedValue(new UntrustedMailDomainError());

    await renderApp();

    await waitForExpectation(() => {
      expect(mockToastError).toHaveBeenCalledWith(
        new UntrustedMailDomainError().message,
        expect.anything(),
      );
    });
    expect(mockApi.getAccountVaultBackup).not.toHaveBeenCalled();
    expect(mockJmapClient.discoverSession).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Encrypted hello");
  });

  it("signs in with JMAP credentials, unlocks the vault, and renders inbox messages", async () => {
    await renderApp();

    expect(mockApi.getAccountVaultBackup).toHaveBeenCalled();
    expect(mockUnlockEncryptedMailVault).toHaveBeenCalledWith(
      "vault-b64",
      "sealed-secret",
      {
        saltB64: "salt-b64",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
      expect.any(Function),
    );
    expect(mockWorkerClient.loadVault).toHaveBeenCalledWith({
      privateKeyArmored: "private-key-armored",
      privateKeyPassphrase: "sealed-secret",
      publicKeyArmored: "public-key-armored",
      previousPrivateKeysArmored: [],
      ownerUserId: "user-1",
      ownAddresses: ["alice@solace.onl"],
    });
    expect(container.textContent).toContain("Encrypted hello");
    expect(container.textContent).toContain("Inbox");
  });

  it("automatically opens a provisioned mailbox when the auth password is still cached", async () => {
    await renderApp();

    await waitForExpectation(() => {
      expect(mockApi.getAccountVaultBackup).toHaveBeenCalled();
      expect(mockUnlockEncryptedMailVault).toHaveBeenCalledWith(
        "vault-b64",
        "sealed-secret",
        {
          saltB64: "salt-b64",
          memoryKiB: 65536,
          iterations: 3,
          parallelism: 4,
        },
        expect.any(Function),
      );
    });
    expect(container.textContent).toContain("Encrypted hello");
  });

  it.each(["getConfig", "getAccountStatus", "getAccountVaultBackup"] as const)("says Mail couldn't open when %s fails and opens it on Try again", async (request) => {
    const answer = mockApi[request].getMockImplementation() as never;
    mockApi[request].mockRejectedValue(new Error("offline"));
    await renderApp();
    await waitForExpectation(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't open your mailbox"),
    );
    expect(container.textContent).not.toContain("Loading…");
    expect(container.textContent).toContain("Mail and Calendar");
    await clickButton("Sign out");
    expect(mockSignOut).toHaveBeenCalledTimes(1);

    mockApi[request].mockImplementation(answer);
    await clickButton("Try again");

    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("opens the mailbox by itself once the mail server answers again", async () => {
    mockApi.getAccountVaultBackup.mockRejectedValueOnce(new Error("offline"));
    await renderApp();
    await waitForExpectation(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't open your mailbox"),
    );
    await act(async () => reportReachability("mail", false));
    await act(async () => reportReachability("mail", true));
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
  });

  it("leaves an outage to the connection card instead of also saying it in a toast", async () => {
    mockApi.getAccountVaultBackup.mockImplementationOnce(async () => {
      reportReachability("mail", false);
      throw new Error("offline");
    });
    await renderApp();
    await waitForExpectation(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't open your mailbox"),
    );
    expect(mockToastError).not.toHaveBeenCalled();
    await act(async () => reportReachability("mail", true));
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
  });

  it("offers a message whose text failed to load again instead of showing it as empty", async () => {
    const answer = mockJmapClient.getMessagesByIds.getMockImplementation();
    mockJmapClient.getMessagesByIds.mockRejectedValue(new Error("offline"));
    mockJmapClient.getThreadMessages.mockResolvedValue([]);
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    await clickButton("Encrypted hello");
    await waitForExpectation(() => expect(container.textContent).toContain("Load body again"));
    // Starring changes the open conversation, which reads its missing text again.
    const failedReads = mockJmapClient.getMessagesByIds.mock.calls.length;
    await clickButton("Star message");
    await waitForExpectation(() => expect(mockJmapClient.getMessagesByIds.mock.calls.length).toBeGreaterThan(failedReads));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(container.textContent).toContain("Load body again");
    expect(mockToastError).toHaveBeenCalledTimes(1);
    const reads = mockJmapClient.getMessagesByIds.mock.calls.length;

    if (answer) mockJmapClient.getMessagesByIds.mockImplementation(answer);
    await clickButton("Load body again");

    await waitForExpectation(() => expect(container.textContent).not.toContain("Load body again"));
    expect(mockJmapClient.getMessagesByIds.mock.calls.length).toBeGreaterThan(reads);
    expect(container.querySelector('[data-testid="conversation-strip"]')?.textContent).toContain("Hello Alice");
  });

  it("says a mail search failed instead of showing the whole folder as its results", async () => {
    mockJmapClient.searchMailboxMessages.mockRejectedValueOnce(new Error("offline"));
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    const searchInput = await openMailboxSearch();
    await act(async () => {
      setInputValue(searchInput, "invoice");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    await waitForExpectation(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't search your mail"),
    );
    expect(container.textContent).not.toContain("Encrypted hello");

    await clickButton("Try again");

    await waitForExpectation(() => expect(container.textContent).toContain("No results for “invoice”"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("focuses inline search on / without inserting the slash or clearing the message list", async () => {
    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "/",
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    const searchInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search messages"]',
    );
    expect(searchInput).not.toBeNull();

    await waitForExpectation(() => {
      expect(document.activeElement).toBe(searchInput);
    });
    expect(searchInput?.value).toBe("");
    expect(container.textContent).toContain("Encrypted hello");
    expect(mockJmapClient.searchMailboxMessages).not.toHaveBeenCalled();
    expect(
      mockJmapClient.searchMailboxMessagesWithFilter,
    ).not.toHaveBeenCalled();
  });

  it("runs server search after typing a query without leaving the list empty while loading", async () => {
    let resolveSearch:
      | ((value: {
          messages: { id: string; subject: string }[];
          total: number;
        }) => void)
      | null = null;
    mockJmapClient.searchMailboxMessages.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve;
        }),
    );

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "hello");
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Searching…");
      expect(container.textContent).not.toContain("Encrypted hello");
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessages).toHaveBeenCalledWith(
        expect.anything(),
        "inbox-1",
        "hello",
        40,
      );
    });

    await act(async () => {
      resolveSearch?.({
        messages: [
          {
            id: "mail-search-1",
            subject: "Matched hello",
          },
        ],
        total: 1,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(
        mockJmapClient.searchMailboxMessagesWithFilter,
      ).not.toHaveBeenCalled();
      expect(container.textContent).toContain("Matched hello");
    });
  });

  it("keeps a loaded inbox message visible when punctuation blocks server FTS", async () => {
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-punct",
          subject: "hi me!",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          preview: "Body",
        },
      ],
      total: 1,
    });
    mockJmapClient.searchMailboxMessages.mockResolvedValue({
      messages: [],
      total: 0,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("hi me!");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "hi me");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessages).toHaveBeenCalledWith(
        expect.anything(),
        "inbox-1",
        "hi me",
        40,
      );
      expect(container.textContent).toContain("hi me!");
    });
  });

  it("shows the search loader while debouncing and after the query changes", async () => {
    let resolveFirstSearch:
      | ((value: {
          messages: { id: string; subject: string }[];
          total: number;
        }) => void)
      | null = null;
    mockJmapClient.searchMailboxMessages.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFirstSearch = resolve;
        }),
    );

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "hello");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Searching…");
      expect(container.textContent).not.toContain("Encrypted hello");
    });

    await act(async () => {
      resolveFirstSearch?.({
        messages: [
          {
            id: "mail-search-1",
            subject: "Matched hello",
          },
        ],
        total: 1,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Matched hello");
    });

    mockJmapClient.searchMailboxMessages.mockImplementation(
      () => new Promise(() => {}),
    );

    await act(async () => {
      setInputValue(searchInput!, "hellos");
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Searching…");
      expect(container.textContent).not.toContain("Encrypted hello");
      expect(container.textContent).not.toContain("Matched hello");
    });
  });

  it("restores the inbox list immediately when search is cleared", async () => {
    mockJmapClient.searchMailboxMessages.mockResolvedValue({
      messages: [],
      total: 0,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "hello");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessages).toHaveBeenCalled();
      expect(container.textContent).not.toContain("Encrypted hello");
    });

    await act(async () => {
      setInputValue(searchInput!, "");
    });

    await waitForExpectation(() => {
      expect(searchInput?.value).toBe("");
      expect(container.textContent).toContain("Encrypted hello");
    });
  });

  it("flushes debounced search immediately when Enter is pressed", async () => {
    mockJmapClient.searchMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-search-enter",
          subject: "Enter matched",
        },
      ],
      total: 1,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "enter");
      searchInput!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessages).toHaveBeenCalledWith(
        expect.anything(),
        "inbox-1",
        "enter",
        40,
      );
      expect(container.textContent).toContain("Enter matched");
    });
  });

  it("lifts typed operators out of the search box on Enter and searches with them as a filter", async () => {
    mockJmapClient.searchMailboxMessagesWithFilter.mockResolvedValue({
      messages: [{ id: "mail-search-operator", subject: "Operator matched" }],
      total: 1,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "budget from:alice");
      searchInput!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(searchInput?.value).toBe("budget");
      expect(mockJmapClient.searchMailboxMessagesWithFilter.mock.calls).toContainEqual([
        expect.anything(),
        "inbox-1",
        { inMailbox: "inbox-1", text: "budget*", from: "alice" },
        40,
      ]);
      expect(container.textContent).toContain("Operator matched");
    });
    expect(mockJmapClient.searchMailboxMessages).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.stringContaining("from:"),
      expect.anything(),
    );
  });

  it("does not run search for whitespace-only input", async () => {
    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "   ");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    await waitForExpectation(() => {
      expect(searchInput?.value).toBe("");
      expect(container.textContent).toContain("Encrypted hello");
      expect(mockJmapClient.searchMailboxMessages).not.toHaveBeenCalled();
      expect(
        mockJmapClient.searchMailboxMessagesWithFilter,
      ).not.toHaveBeenCalled();
    });
  });

  it("shows an empty search state instead of flashing inbox messages", async () => {
    mockJmapClient.searchMailboxMessages.mockResolvedValue({
      messages: [],
      total: 0,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "nomatch");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessages).toHaveBeenCalled();
      expect(container.textContent).toContain("No results for “nomatch”");
      expect(container.textContent).toContain("Search covers Inbox only.");
      expect(container.textContent).not.toContain("Encrypted hello");
    });

    act(() => {
      setInputValue(searchInput!, "");
    });

    expect(container.textContent).not.toContain(
      "No messages match these filters",
    );
    expect(container.textContent).toContain("Encrypted hello");
  });

  it("offers filters, people and this session's searches while the empty search field is focused", async () => {
    // The one-time on-device search question would take focus from the field on the first search.
    localStorage.setItem("search:private-content-index-consent", "declined");
    mockJmapClient.searchMailboxMessages.mockResolvedValue({ messages: [], total: 0 });
    mockJmapClient.searchMailboxMessagesWithFilter.mockResolvedValue({ messages: [], total: 0 });

    await renderApp();
    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const suggestions = () =>
      container.querySelector<HTMLElement>('[role="region"][aria-label="Search suggestions"]');
    const suggestion = (name: string) =>
      Array.from(suggestions()?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent === name || button.getAttribute("aria-label") === name,
      );
    expect(suggestions()).toBeNull();

    const searchInput = await openMailboxSearch();
    expect(suggestions()?.textContent).toContain("Narrow to");
    expect(suggestion("Mail from Carol Diaz")?.textContent).toBe("Carol");
    expect(suggestions()?.textContent).not.toContain("Recent");

    await act(async () => {
      suggestion("Unread")?.click();
    });
    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessagesWithFilter).toHaveBeenCalled();
      expect(suggestions()).toBeNull();
    });
    expect(document.activeElement).toBe(searchInput);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')?.click();
    });
    expect(suggestions()).toBeNull();
    expect(document.activeElement).toBe(searchInput);

    setInputValue(searchInput, "invoice");
    expect(suggestions()).toBeNull();
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    setInputValue(searchInput, "");
    await waitForExpectation(() => {
      expect(suggestion("invoice")).toBeDefined();
    });

    await act(async () => {
      suggestion("invoice")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(searchInput.value).toBe("invoice");
    await waitForExpectation(() => {
      expect(mockJmapClient.searchMailboxMessages).toHaveBeenCalledWith(expect.anything(), "inbox-1", "invoice", 40);
    });

    setInputValue(searchInput, "");
    expect(suggestions()).not.toBeNull();
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(suggestions()).toBeNull();
    localStorage.removeItem("search:private-content-index-consent");
  });

  it("clears inline search before another mailbox is opened", async () => {
    mockJmapClient.getMailboxMessages.mockImplementation(
      async (...args: unknown[]) => {
        const mailboxId = args[1] as string;
        if (mailboxId === "sent-1") {
          return {
            messages: [
              {
                id: "mail-sent-1",
                subject: "Sent item",
                from: [{ email: "alice@solace.onl", name: "Alice" }],
                receivedAt: "2026-05-06T21:10:00.000Z",
                preview: "Sent body",
              },
            ],
            total: 1,
          };
        }
        return {
          messages: [
            {
              id: "mail-1",
              subject: "Encrypted hello",
              from: [{ email: "bob@solace.onl", name: "Bob" }],
              receivedAt: "2026-05-06T21:10:00.000Z",
              preview: "Hello Alice",
            },
          ],
          total: 1,
        };
      },
    );

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const searchInput = await openMailboxSearch();

    await act(async () => {
      setInputValue(searchInput!, "hello");
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    await waitForExpectation(() => {
      expect(searchInput?.value).toBe("hello");
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')?.click();
    });

    const sentMailboxButton = Array.from(
      container.querySelectorAll("button"),
    ).find((button) => button.textContent === "Sent Items");
    expect(sentMailboxButton).toBeDefined();

    await act(async () => {
      sentMailboxButton!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(
        container.querySelector<HTMLInputElement>('input[aria-label="Search messages"]')?.value,
      ).toBe("");
      expect(container.textContent).toContain("Sent item");
      expect(container.textContent).not.toContain("Encrypted hello");
    });
  });

  it("reopens a mailbox from memory and downloads only messages it has not held", async () => {
    const from = [{ email: "bob@solace.onl", name: "Bob" }];
    mockJmapClient.getMailboxMessages.mockImplementation(async (...args) =>
      args[1] === "sent-1"
        ? { messages: [{ id: "sent-a", subject: "Sent note", from, receivedAt: "2026-05-05T09:00:00.000Z" }], total: 1 }
        : { messages: [{ id: "mail-1", subject: "Encrypted hello", from, receivedAt: "2026-05-06T21:10:00.000Z" }], total: 1 },
    );
    mockJmapClient.getMailboxMessageFlags.mockImplementation(async (...args) =>
      args[1] === "sent-1"
        ? { flags: [{ id: "sent-a", keywords: { $seen: true }, mailboxIds: { "sent-1": true } }], total: 1 }
        : {
            flags: [
              { id: "mail-2", keywords: {}, mailboxIds: { "inbox-1": true } },
              { id: "mail-1", keywords: { $seen: true }, mailboxIds: { "inbox-1": true } },
            ],
            total: 2,
          },
    );
    mockJmapClient.getMessagesByIds.mockResolvedValue([
      { id: "mail-2", subject: "Fresh arrival", from, receivedAt: "2026-05-07T08:00:00.000Z" },
    ]);
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    const clickButton = (label: string) =>
      act(async () => {
        Array.from(container.querySelectorAll("button"))
          .find((button) => button.textContent === label)
          ?.click();
      });

    await clickButton("Sent Items");
    await waitForExpectation(() => expect(container.textContent).toContain("Sent note"));
    // The thread prefetch already holds Sent, so opening it downloads its list only once.
    expect(mockJmapClient.getMailboxMessages.mock.calls.filter((call) => call[1] === "sent-1")).toHaveLength(1);
    mockJmapClient.getMailboxMessages.mockClear();
    mockJmapClient.getMailboxMessageFlags.mockClear();

    await clickButton("Inbox");
    await waitForExpectation(() => expect(container.textContent).toContain("Fresh arrival"));
    expect(container.textContent).toContain("Encrypted hello");
    expect(mockJmapClient.getMailboxMessages).not.toHaveBeenCalled();
    expect(mockJmapClient.getMailboxMessageFlags.mock.calls.map((call) => call[1]).sort()).toEqual(["inbox-1", "sent-1"]);
    expect(mockJmapClient.getMessagesByIds).toHaveBeenCalledWith(expect.anything(), ["mail-2"], { includeBodies: false });
  });

  it("does not auto-open the newest message on desktop", async () => {
    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    expect(container.querySelector('button[aria-label="Reply"]')).toBeNull();
  });

  it("keeps the reader beside the list on desktop and returns it to the empty state when the message closes", async () => {
    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });
    expect(container.textContent).toContain("Nothing open");

    const messageButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Encrypted hello",
    );
    await act(async () => {
      messageButton?.click();
      await Promise.resolve();
    });

    const findCloseButton = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close message"]',
      );
    await waitForExpectation(() => {
      expect(findCloseButton()).not.toBeNull();
    });
    expect(container.textContent).not.toContain("Nothing open");

    act(() => {
      findCloseButton()?.click();
    });

    expect(container.querySelector('button[aria-label="Reply"]')).toBeNull();
    expect(container.textContent).toContain("Nothing open");
  });

  it("shows a conversation's header at once and its body once the thread has loaded", async () => {
    const message = {
      id: "thread-latest",
      threadId: "thread-1",
      subject: "Trip plans",
      from: [{ email: "bob@solace.onl" }],
      to: [{ email: "alice@solace.onl" }],
      receivedAt: "2026-11-10T10:00:00Z",
      textBody: [{ partId: "text" }],
      bodyValues: { text: { value: "Latest reply" } },
    };
    let resolveThread: (messages: unknown[]) => void = () => {};
    mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [message], total: 1 });
    mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
    mockJmapClient.getThreadMessages.mockImplementation(
      () => new Promise((resolve) => { resolveThread = resolve; }),
    );
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Trip plans"));

    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Trip plans")
        ?.click();
    });
    const layer = () => container.querySelector("[data-mail-reader-content]");
    await waitForExpectation(() => expect(layer()?.querySelector("[data-conversation-loading]")).not.toBeNull());
    expect(layer()?.hasAttribute("inert")).toBe(false);
    expect(layer()?.textContent).toContain("Trip plans");

    await act(async () => {
      resolveThread([message]);
    });
    await waitForExpectation(() => expect(layer()?.querySelector("[data-conversation-loading]")).toBeNull());
    expect(layer()?.textContent).toContain("Trip plans");
  });

  it("does not auto-open the newest message on mobile", async () => {
    mockUseIsMobile.mockReturnValue(true);

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    expect(container.querySelector('button[aria-label="Reply"]')).toBeNull();
  });

  it("shows the loading skeleton until the stored mail vault opens", async () => {
    let resolveUnlock: ((value: any) => void) | null = null;
    mockUnlockEncryptedMailVault.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUnlock = resolve;
        }),
    );

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MailApp />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Loading…");
      expect(container.textContent).not.toContain("Migrate mailbox");
    });
    await act(async () => {
      resolveUnlock?.({
        userId: "user-1",
        email: "alice@solace.onl",
        publicKeyArmored: "public-key-armored",
        publicKeyFingerprint: "ABCD1234EF567890",
        encryptedPrivateKeyArmored: "private-key-armored",
        kdf: "argon2id",
        kdfParams: {
          saltB64: "salt-b64",
          memoryKiB: 65536,
          iterations: 3,
          parallelism: 4,
        },
        vaultVersion: 1,
        createdAt: "2026-05-06T21:00:00.000Z",
      });
      await Promise.resolve();
    });
  });

  it("loads messages for the selected mailbox folder", async () => {
    mockJmapClient.getMailboxMessages.mockReset();
    mockJmapClient.getMailboxMessages.mockImplementation(
      async (...args: any[]) => {
        const mailboxId = args[1] as string;
        if (mailboxId === "junk-1") {
          return {
            messages: [
              {
                id: "mail-2",
                subject: "Junk hello",
                from: [{ email: "spam@example.com", name: "Spammer" }],
                receivedAt: "2026-05-06T21:11:00.000Z",
                textBody: [{ partId: "text" }],
                bodyValues: { text: { value: "Junk body" } },
              },
            ],
            total: 1,
          };
        }

        return {
          messages: [
            {
              id: "mail-1",
              subject: "Inbox hello",
              from: [{ email: "bob@solace.onl", name: "Bob" }],
              receivedAt: "2026-05-06T21:10:00.000Z",
              textBody: [{ partId: "text" }],
              bodyValues: { text: { value: "Inbox body" } },
            },
          ],
          total: 1,
        };
      },
    );

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Inbox hello");
    });

    const junkButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Junk Mail"),
    );

    await act(async () => {
      junkButton?.click();
      await Promise.resolve();
    });

    expect(mockJmapClient.getMailboxMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: "http://192.168.2.213:8080/jmap/",
      }),
      "junk-1",
      expect.objectContaining({ limit: 25, position: 0 }),
    );
    expect(container.textContent).toContain("Junk hello");
  });

  it("sends plaintext mail without looking up recipient keys", async () => {
    mockJmapClient.getMailboxMessages.mockReset();
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-1",
          subject: "Encrypted hello",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello Alice" } },
        },
      ],
      total: 1,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const composeButton = container.querySelector(
      '[aria-label="Compose"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      composeButton?.click();
      await Promise.resolve();
    });

    setInputValue(
      container.querySelector(
        'input[placeholder="Recipient"]',
      ) as HTMLInputElement,
      "recipient@external.test",
    );
    setInputValue(
      container.querySelector(
        'input[placeholder="Subject"]',
      ) as HTMLInputElement,
      "Hello",
    );
    act(() => {
      const textarea = container.querySelector(
        "textarea",
      ) as HTMLTextAreaElement;
      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      );

      descriptor?.set?.call(textarea, "Plaintext body");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const sendButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Send message",
    );

    await act(async () => {
      sendButton?.click();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(mockJmapClient.getMailboxMessages).toHaveBeenCalledWith(
        expect.objectContaining({
          apiUrl: "http://192.168.2.213:8080/jmap/",
        }),
        "inbox-1",
        expect.objectContaining({ limit: 25 }),
      );
    });

    expect(mockApi.getRecipientKey).not.toHaveBeenCalled();
    // External mail is submitted in plaintext, but the stored Sent copy is sealed to the sender's own key only.
    expect(mockWorkerClient.encryptForRecipients).toHaveBeenCalledWith({
      plaintext: expect.stringContaining("Plaintext body"),
      recipientPublicKeysArmored: ["public-key-armored"],
    });
    for (const [call] of mockWorkerClient.encryptForRecipients.mock.calls) {
      expect(call.recipientPublicKeysArmored).toEqual(["public-key-armored"]);
    }
    expect(mockJmapClient.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: "http://192.168.2.213:8080/jmap/",
      }),
      expect.objectContaining({
        draftsMailboxId: "drafts-1",
        sentMailboxId: "sent-1",
        fromEmail: "alice@solace.onl",
        to: ["recipient@external.test"],
        subject: "Hello",
        textBody: "Plaintext body",
        identityId: "identity-1",
        sentCopyCiphertext: {
          blobId: "sealed-blob",
          size: 64,
          type: "text/plain",
        },
      }),
    );
  });

  it("leaves the list and the open mail alone while a message is typed", async () => {
    await renderApp();
    await waitForExpectation(() => expect(container.querySelector("[data-message-row]")).not.toBeNull());
    await act(async () => container.querySelector<HTMLButtonElement>("[data-message-row] button")?.click());
    await waitForExpectation(() => expect(container.querySelector("[data-mail-read-state]")).not.toBeNull());
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Compose"]')?.click());
    const subject = container.querySelector<HTMLInputElement>('input[placeholder="Subject"]');
    if (!subject) throw new Error("Compose did not open");
    const before = { ...mockPaneRenders };
    for (const value of ["H", "He", "Hey"]) setInputValue(subject, value);
    expect(subject.value).toBe("Hey");
    expect(mockPaneRenders).toEqual(before);
  });

  it("offers the app switch, the mailbox menu and compose on a phone", async () => {
    mockUseIsMobile.mockReturnValue(true);

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Mail and Calendar");
    });
    expect(
      container.querySelector('button[data-test="mailbox-menu"]')?.textContent,
    ).toMatch(/^Inbox.*, change mailbox$/);

    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Compose"]')?.click();
    });

    await waitForExpectation(() => {
      expect(
        container.querySelector('input[placeholder="Recipient"]'),
      ).not.toBe(null);
    });
  });

  it("hands mobile full compose to the composer instead of keeping the mobile chrome visible", async () => {
    mockUseIsMobile.mockReturnValue(true);

    await renderApp();

    const composeButton = container.querySelector(
      'button[aria-label="Compose"]',
    ) as HTMLButtonElement | null;

    act(() => {
      composeButton?.click();
    });

    const expandButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Expand compose",
    );

    act(() => {
      expandButton?.click();
    });

    await waitForExpectation(() => {
      expect(
        container.querySelector('input[placeholder="Recipient"]'),
      ).not.toBe(null);
    });

    expect(container.querySelector("header")?.closest("[inert]")).not.toBeNull();
  });

  it("encrypts internal mail before sending it through the JMAP proxy", async () => {
    mockJmapClient.getMailboxMessages.mockReset();
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-1",
          subject: "Encrypted hello",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello Alice" } },
        },
      ],
      total: 1,
    });

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const composeButton = container.querySelector(
      '[aria-label="Compose"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      composeButton?.click();
      await Promise.resolve();
    });

    setInputValue(
      container.querySelector(
        'input[placeholder="Recipient"]',
      ) as HTMLInputElement,
      "bob@solace.onl",
    );
    setInputValue(
      container.querySelector(
        'input[placeholder="Subject"]',
      ) as HTMLInputElement,
      "Hello",
    );
    act(() => {
      const textarea = container.querySelector(
        "textarea",
      ) as HTMLTextAreaElement;
      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      );

      descriptor?.set?.call(textarea, "Secret body");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const sendButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Send message",
    );

    expect(sendButton).toBeDefined();
    await act(async () => sendButton!.click());
    await waitForExpectation(() => {
      expect(mockJmapClient.sendMessage).toHaveBeenCalled();
    });

    expect(mockApi.getRecipientKey).toHaveBeenCalledWith("bob@solace.onl");
    expect(mockWorkerClient.encryptForRecipients).toHaveBeenCalledWith({
      plaintext: "Secret body",
      recipientPublicKeysArmored: expect.arrayContaining([
        "public-key-armored",
        "bob-public-key",
      ]),
    });
    expect(mockJmapClient.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        apiUrl: "http://192.168.2.213:8080/jmap/",
      }),
      expect.objectContaining({
        draftsMailboxId: "drafts-1",
        sentMailboxId: "sent-1",
        fromEmail: "alice@solace.onl",
        to: ["bob@solace.onl"],
        subject: "Hello",
        textBody:
          "-----BEGIN PGP MESSAGE-----\nVersion: OpenPGP\n\nciphertext\n-----END PGP MESSAGE-----",
        identityId: "identity-1",
      }),
    );
  });

  it("adds a sent quick reply into the active conversation immediately", async () => {
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-1",
          threadId: "thread-1",
          messageId: ["<mail-1@example.com>"],
          subject: "Encrypted hello",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          to: [{ email: "alice@solace.onl", name: "Alice" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello Alice" } },
        },
      ],
      total: 1,
    });
    mockJmapClient.getThreadMessages.mockResolvedValue([
      {
        id: "mail-1",
        threadId: "thread-1",
        messageId: ["<mail-1@example.com>"],
        subject: "Encrypted hello",
        from: [{ email: "bob@solace.onl", name: "Bob" }],
        to: [{ email: "alice@solace.onl", name: "Alice" }],
        receivedAt: "2026-05-06T21:10:00.000Z",
        textBody: [{ partId: "text" }],
        bodyValues: { text: { value: "Hello Alice" } },
      },
    ]);

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const messageButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Encrypted hello",
    );

    await act(async () => {
      messageButton?.click();
      await Promise.resolve();
    });

    const quickReplyButton = Array.from(
      container.querySelectorAll("button"),
    ).find((element) => element.textContent === "Send reply");

    await act(async () => {
      quickReplyButton?.click();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain(
        "alice@solace.onl|Re: Encrypted hello|Thanks!",
      );
    });
  });

  it("adds a sent compose reply into the active conversation immediately", async () => {
    localStorage.setItem(
      "mail:composeSettings",
      JSON.stringify({
        plainTextMode: true,
        attachmentReminderEnabled: false,
        attachmentReminderKeywords: [],
        replySignaturePosition: "below_quote",
        signatureSeparatorEnabled: true,
        autoSelectReplyIdentity: false,
      }),
    );
    mockJmapClient.getMailboxMessages.mockResolvedValue({
      messages: [
        {
          id: "mail-1",
          threadId: "thread-1",
          messageId: ["<mail-1@example.com>"],
          subject: "Encrypted hello",
          from: [{ email: "bob@solace.onl", name: "Bob" }],
          to: [{ email: "alice@solace.onl", name: "Alice" }],
          receivedAt: "2026-05-06T21:10:00.000Z",
          textBody: [{ partId: "text" }],
          bodyValues: { text: { value: "Hello Alice" } },
        },
      ],
      total: 1,
    });
    mockJmapClient.getThreadMessages.mockResolvedValue([
      {
        id: "mail-1",
        threadId: "thread-1",
        messageId: ["<mail-1@example.com>"],
        subject: "Encrypted hello",
        from: [{ email: "bob@solace.onl", name: "Bob" }],
        to: [{ email: "alice@solace.onl", name: "Alice" }],
        receivedAt: "2026-05-06T21:10:00.000Z",
        textBody: [{ partId: "text" }],
        bodyValues: { text: { value: "Hello Alice" } },
      },
    ]);

    await renderApp();

    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });

    const messageButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Encrypted hello",
    );

    await act(async () => {
      messageButton?.click();
      await Promise.resolve();
    });

    const replyButton = container.querySelector(
      'button[aria-label="Reply"]',
    ) as HTMLButtonElement | null;

    await act(async () => {
      replyButton?.click();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      const textarea = container.querySelector(
        "textarea",
      ) as HTMLTextAreaElement | null;
      expect(textarea?.value).toContain("Hello Alice");
    });

    act(() => {
      const textarea = container.querySelector(
        "textarea",
      ) as HTMLTextAreaElement;
      const descriptor = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      );

      descriptor?.set?.call(textarea, "Compose reply body");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const sendButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Send message",
    );

    await act(async () => {
      sendButton?.click();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(mockWorkerClient.encryptForRecipients).toHaveBeenCalledWith(
        expect.objectContaining({
          plaintext: expect.stringContaining("Compose reply body"),
        }),
      );
    });

    await waitForExpectation(() => {
      expect(container.textContent).toContain(
        "alice@solace.onl|Re: Encrypted hello|Compose reply body",
      );
    });
  });

  it("discards an inbox response that arrives after the account keys lock", async () => {
    type Page = Awaited<ReturnType<StalwartJmapClient["getMailboxMessages"]>>;
    let finish: (value: Page) => void = () => { throw new Error("Inbox request not started"); };
    let requested = false;
    mockJmapClient.getMailboxMessages.mockImplementationOnce(() => new Promise<Page>((resolve) => {
      finish = resolve;
      requested = true;
    }));
    await renderApp();
    await waitForExpectation(() => expect(requested).toBe(true));
    await act(async () => {
      mockE2eeSession.unlocked = false;
      for (const listener of mockE2eeSession.listeners) listener();
      finish({ messages: [{ id: "synthetic-delayed-message", subject: "Synthetic delayed inbox", from: [], receivedAt: "2026-04-04T00:00:00Z" }], total: 1, hasMore: false });
    });
    expect(container.textContent).not.toContain("Synthetic delayed inbox");
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map((entry) => entry.state.data))).not.toContain("synthetic-delayed-message");
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("withholds an already open inbox when the account keys lock", async () => {
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    await act(async () => {
      mockE2eeSession.unlocked = false;
      for (const listener of mockE2eeSession.listeners) listener();
    });
    expect(container.textContent).not.toContain("Encrypted hello");
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("reopens with the current keys when the same account unlocks again during startup", async () => {
    type Page = Awaited<ReturnType<StalwartJmapClient["getMailboxMessages"]>>;
    let finish: (value: Page) => void = () => { throw new Error("Inbox request not started"); };
    let requested = false;
    mockJmapClient.getMailboxMessages.mockImplementationOnce(() => new Promise<Page>((resolve) => {
      finish = resolve;
      requested = true;
    }));
    await renderApp();
    await waitForExpectation(() => expect(requested).toBe(true));
    await act(async () => {
      mockActiveE2eeSession = { ...mockActiveE2eeSession, accountKey: {} };
      for (const listener of mockE2eeSession.listeners) listener();
      finish({ messages: [], total: 0, hasMore: false });
    });
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("waits for the account keys before requesting a mail token or opening the mailbox", async () => {
    mockE2eeSession.unlocked = false;

    await renderApp();
    expect(mockUnlockEncryptedMailVault).not.toHaveBeenCalled();
    expect(mockJmapClient.discoverSession).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();

    await act(async () => {
      mockE2eeSession.unlocked = true;
      for (const listener of mockE2eeSession.listeners) listener();
      await Promise.resolve();
    });

    await waitForExpectation(() => {
      expect(mockUnlockEncryptedMailVault).toHaveBeenCalledWith(
        "vault-b64",
        "sealed-secret",
        expect.any(Object),
        expect.any(Function),
      );
    });
    await waitForExpectation(() => {
      expect(container.textContent).toContain("Encrypted hello");
    });
  });

  function attachmentFile(): File {
    const file = new File(["Synthetic attachment"], "fixture.txt", {
      type: "text/plain",
    });
    Object.defineProperty(file, "arrayBuffer", {
      value: async () =>
        new TextEncoder().encode("Synthetic attachment").buffer,
    });
    return file;
  }

  async function composeWithAttachment(
    recipient: string,
  ): Promise<HTMLButtonElement> {
    mockComposeAttachmentFiles = [attachmentFile()];
    await renderApp();
    await waitForExpectation(() =>
      expect(container.textContent).toContain("Encrypted hello"),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Compose"]')
        ?.click(),
    );
    const recipientInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="Recipient"]',
    );
    const subjectInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="Subject"]',
    );
    if (!recipientInput || !subjectInput)
      throw new Error("Missing compose fields");
    setInputValue(recipientInput, recipient);
    setInputValue(subjectInput, "Attachment proof");
    await act(async () => {
      const body = container.querySelector("textarea");
      if (!body) throw new Error("Missing compose body");
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(body, "See attached");
      body.dispatchEvent(new Event("input", { bubbles: true }));
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Attach fixture")
        ?.click();
    });
    const button = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Send message",
    );
    if (!button) throw new Error("Missing send action");
    return button;
  }

  async function withOutgoingStorage(check: (save: typeof outgoingStore.saveOutgoing) => Promise<void>) {
    const save = jest.spyOn(outgoingStore, "saveOutgoing").mockResolvedValue(undefined);
    const claim = jest.spyOn(outgoingStore, "claimOutgoing").mockResolvedValue(() => {});
    Object.defineProperty(navigator, "locks", { configurable: true, value: {} });
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
    try {
      await check(outgoingStore.saveOutgoing);
    } finally {
      mockE2eeSession.unlocked = false;
      await act(async () => { for (const listener of mockE2eeSession.listeners) listener(); });
      mockE2eeSession.unlocked = true;
      Reflect.deleteProperty(navigator, "locks");
      Reflect.deleteProperty(globalThis, "indexedDB");
      save.mockRestore();
      claim.mockRestore();
    }
  }

  it("reopens a failed background quick reply with its files and original send scope", async () => {
    mockQuickReplyFiles = [attachmentFile()];
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === label);
    await act(async () => button("Encrypted hello")?.click());
    await withOutgoingStorage(async () => {
      mockJmapClient.sendMessage.mockRejectedValueOnce(new Error("Send refused"));
      await act(async () => button("Send reply")?.click());
      await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1));
      const action = mockToastError.mock.calls.at(-1)?.[1]?.action;
      if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Open");
      await act(async () => { Reflect.apply(action.onClick, action, []); });
      const bridge = getMailComposeBridge();
      expect(bridge?.getDraft()).toMatchObject({
        body: expect.stringContaining("Thanks!"), attachments: mockQuickReplyFiles, composeMode: "reply",
      });
      expect(mockJmapClient.sendMessage.mock.calls[0]?.[1].sendScope).toBe(`compose:${bridge?.getComposeSessionId()}`);
    });
  });

  it("keeps a failed background send with its attachment while a new message is open", async () => {
    const button = await composeWithAttachment("peer@example.com");
    await withOutgoingStorage(async (save) => {
      let fail = () => {};
      mockJmapClient.sendMessage.mockImplementationOnce(() => new Promise((_resolve, reject) => {
        fail = () => reject(new Error("Send refused"));
      }));
      await act(async () => button.click());
      await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1));
      expect(save).toHaveBeenCalledWith(expect.objectContaining(mockActiveE2eeSession), expect.any(String), expect.objectContaining({
        draft: expect.objectContaining({ subject: "Attachment proof", attachments: mockComposeAttachmentFiles }),
      }));
      expect(container.querySelector('input[placeholder="Subject"]')).toBeNull();
      await act(async () => getMailComposeBridge()?.seedNewMessage({ email: "new@example.com" }));
      await act(async () => fail());
      const action = mockToastError.mock.calls.at(-1)?.[1]?.action;
      if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Open");
      await act(async () => { Reflect.apply(action.onClick, action, []); });
      expect(getMailComposeBridge()?.getDraft().to).toContain("new@example.com");
      expect(mockToast).toHaveBeenCalledWith("Your message opens when you close this one.");
    });
  });

  it("routes encrypted compose attachments through import and ignores a same-session double click", async () => {
    const button = await composeWithAttachment("bob@solace.onl");
    let currentAtSubmission = false;
    mockJmapClient.sendMessage.mockImplementationOnce(async (_session, input) => {
      currentAtSubmission = input.isCurrent?.() ?? false;
      return { emailId: "sent", threadId: null, submissionId: "submission" };
    });
    await act(async () => {
      button.click();
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForExpectation(() =>
      expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1),
    );
    const message = mockJmapClient.sendMessage.mock.calls[0]?.[1];
    expect(message).toMatchObject({
      sendScope: expect.stringMatching(/^compose:/),
      textBody: "",
      pgpMimeMessage: expect.stringContaining("BEGIN PGP MESSAGE"),
      contentFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(currentAtSubmission).toBe(true);
    expect(message?.isCurrent?.()).toBe(true);
    expect(message?.isUiCurrent?.()).toBe(false);
    expect(message?.attachments).toBeUndefined();
    expect(mockJmapClient.uploadPreparedAttachment).not.toHaveBeenCalled();
  });

  it("uploads external compose attachments only through the plaintext route", async () => {
    const button = await composeWithAttachment("peer@example.com");
    let release = () => {};
    const pending = new Promise<void>((resolve) => { release = resolve; });
    mockJmapClient.ensureEncryptOnAppendDisabled.mockClear().mockReturnValueOnce(pending);
    await act(async () => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForExpectation(() => expect(mockJmapClient.ensureEncryptOnAppendDisabled).toHaveBeenCalled());
    expect(mockJmapClient.uploadPreparedAttachment).not.toHaveBeenCalled();
    expect(mockJmapClient.sendMessage).not.toHaveBeenCalled();
    await act(async () => release());
    await waitForExpectation(() =>
      expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1),
    );
    expect(mockJmapClient.uploadPreparedAttachment).toHaveBeenCalledTimes(1);
    expect(mockJmapClient.uploadPreparedAttachment).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.any(Function));
    expect(mockJmapClient.sendMessage.mock.calls[0]?.[1]).toMatchObject({
      sendScope: expect.stringMatching(/^compose:/),
      attachments: [expect.objectContaining({ blobId: "plain-attachment" })],
      pgpMimeMessage: undefined,
    });
  });

  it("resumes a dropped upload on the browser online event and submits once", async () => {
    const button = await composeWithAttachment("peer@example.com");
    mockJmapClient.uploadPreparedAttachment.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => button.click());
    await waitForExpectation(() => expect(mockJmapClient.uploadPreparedAttachment).toHaveBeenCalledTimes(1));
    expect(mockJmapClient.sendMessage).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1));
    expect(mockJmapClient.uploadPreparedAttachment).toHaveBeenCalledTimes(2);
  });

  it("uploads nothing again for a message that may be out", async () => {
    const button = await composeWithAttachment("peer@example.com");
    mockJmapClient.sendMessage.mockImplementationOnce(async (_session, input) => {
      getMailSendAttemptStore("account").restore(input.sendScope, {
        accountId: "account", messageId: "m@solace.test", fingerprint: "a".repeat(64), submissionToken: "c".repeat(32),
        requestedAt: Date.now(), hasSentCopy: false, acknowledged: null,
      });
      throw new Error(UNKNOWN_SUBMISSION);
    });
    const press = () =>
      act(async () => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await press();
    await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1));
    expect(mockJmapClient.uploadPreparedAttachment).toHaveBeenCalledTimes(1);
    await waitForExpectation(() => expect(button.disabled).toBe(false));
    const [first] = mockJmapClient.sendMessage.mock.calls;
    mockJmapClient.uploadTextBlob.mockClear();
    mockWorkerClient.encryptForRecipients.mockClear();
    await press();
    await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(2));
    expect(mockJmapClient.uploadPreparedAttachment).toHaveBeenCalledTimes(1);
    expect(mockJmapClient.uploadTextBlob).not.toHaveBeenCalled();
    expect(mockWorkerClient.encryptForRecipients).not.toHaveBeenCalled();
    expect(mockJmapClient.sendMessage.mock.calls[1]?.[1].contentFingerprint).toBe(first?.[1].contentFingerprint);
  });

  it("opens the next message only once the one being sent is out, so neither replaces the other", async () => {
    const button = await composeWithAttachment("bob@solace.onl");
    let finish: ((value: { emailId: string; threadId: string | null; submissionId: string }) => void) | undefined;
    mockJmapClient.sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1));
    await act(async () => getMailComposeBridge()?.seedNewMessage({ email: "carol@solace.onl", name: "Carol" }));
    expect(getMailComposeBridge()?.getDraft()).toMatchObject({ subject: "Attachment proof", attachments: [expect.any(File)] });
    expect(mockJmapClient.sendMessage.mock.calls[0]?.[1].isCurrent?.()).toBe(true);

    await act(async () => { finish?.({ emailId: "sent", threadId: "thread", submissionId: "receipt" }); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitForExpectation(() => expect(getMailComposeBridge()?.getDraft()).toMatchObject({ to: "Carol <carol@solace.onl>", subject: "", attachments: [] }));
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("undoes a held send whose copy it has to look up, and never over the message being written", async () => {
    const button = await composeWithAttachment("bob@solace.onl");
    mockJmapClient.syncMailServerPolicy.mockResolvedValue({ ...resolveMailServerPolicy({}), maxDelayedSendSeconds: 600 });
    mockJmapClient.sendMessage.mockResolvedValueOnce({ emailId: "", threadId: null, submissionId: "queued" });
    mockJmapClient.findScheduledCopy.mockResolvedValueOnce("sealed-copy");
    mockJmapClient.cancelHeldSubmission.mockResolvedValueOnce("canceled");
    await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitForExpectation(() => expect(mockToast.mock.calls.map(([title]) => title)).toContain("Sending…"));
    const action = mockToast.mock.calls.find(([title]) => title === "Sending…")?.[1]?.action;
    if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Undo");
    await act(async () => getMailComposeBridge()?.seedNewMessage({ email: "carol@solace.onl", name: "Carol" }));

    await act(async () => { Reflect.apply(action.onClick, action, []); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(mockJmapClient.findScheduledCopy).toHaveBeenCalledWith(expect.anything(), "queued");
    expect(mockJmapClient.cancelHeldSubmission).toHaveBeenCalledWith(expect.anything(), { submissionId: "queued", copyEmailId: "sealed-copy", draftsMailboxId: "drafts-1" });
    expect(getMailComposeBridge()?.getDraft()).toMatchObject({ to: "Carol <carol@solace.onl>", attachments: [] });

    await act(async () => container.querySelector<HTMLButtonElement>('[data-message-row="mail-1"] button')?.click());
    await waitForExpectation(() => expect(getMailComposeBridge()?.getDraft()).toMatchObject({ subject: "Attachment proof", body: "See attached", attachments: [expect.any(File)] }));
    expect(getMailComposeBridge()?.getDraftIdRef()).toBe("sealed-copy");
  });

  it("keeps a message in the full editor when its send fails, and lets the waiting one in only once it was sent", async () => {
    await composeWithAttachment("bob@solace.onl");
    const press = (label: string) => act(async () => {
      Array.from(container.querySelectorAll("button")).find((button) => button.textContent === label)?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await press("Expand compose");
    await act(async () => {
      const bridge = getMailComposeBridge();
      if (bridge) bridge.restoreDraft({ ...bridge.getDraft(), subject: "Undone meanwhile" }, null);
    });
    mockJmapClient.sendMessage.mockRejectedValueOnce(new Error("The mail server refused it."));
    await press("Send message");
    await waitForExpectation(() => expect(mockToast.error).toHaveBeenCalledWith("The mail server refused it.", expect.anything()));
    // Long enough for a waiting message to open.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    const subject = () => container.querySelector<HTMLInputElement>('input[placeholder="Subject"]')?.value;
    expect(subject()).toBe("Attachment proof");
    expect(getMailComposeBridge()?.getDraft()).toMatchObject({ subject: "Attachment proof", attachments: [expect.any(File)] });

    await press("Send message");
    await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(2));
    await waitForExpectation(() => expect(subject()).toBe("Undone meanwhile"));
  });

  it("stops a stale vault before encrypting or uploading compose attachments", async () => {
    const button = await composeWithAttachment("peer@example.com");
    mockWorkerClient.isVerificationContextCurrent.mockReturnValue(false);
    await act(async () => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockWorkerClient.encryptForRecipients).not.toHaveBeenCalled();
    expect(mockJmapClient.uploadPreparedAttachment).not.toHaveBeenCalled();
    expect(mockJmapClient.sendMessage).not.toHaveBeenCalled();
    expect(
      container.querySelector('input[placeholder="Subject"]'),
    ).not.toBeNull();
  });

  it("routes quick-reply attachments through import with a separate session scope", async () => {
    mockQuickReplyFiles = [attachmentFile()];
    await renderApp();
    await waitForExpectation(() =>
      expect(container.textContent).toContain("Encrypted hello"),
    );
    const open = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Encrypted hello",
    );
    await act(async () => open?.click());
    const button = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Send reply",
    );
    await act(async () => {
      button?.click();
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitForExpectation(() =>
      expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1),
    );
    expect(mockJmapClient.sendMessage.mock.calls[0]?.[1]).toMatchObject({
      sendScope: expect.stringMatching(/^compose:/),
      textBody: "",
      pgpMimeMessage: expect.stringContaining("BEGIN PGP MESSAGE"),
      contentFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(mockJmapClient.uploadPreparedAttachment).not.toHaveBeenCalled();
  });

  describe("who a reply reaches", () => {
    const self = "alice@solace.onl";
    const loaded = (fields: Record<string, unknown>) => ({
      id: "mail-1",
      threadId: "thread-1",
      subject: "Encrypted hello",
      from: [{ email: "bob@example.com", name: "Bob" }],
      to: [{ email: self }],
      receivedAt: "2026-05-06T21:10:00.000Z",
      textBody: [{ partId: "text" }],
      bodyValues: { text: { value: "Hello Alice" } },
      ...fields,
    });

    async function openMessage(message: ReturnType<typeof loaded>, conversation = [message]) {
      const { bodyValues: _bodyValues, textBody: _textBody, ...listCopy } = message;
      mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [listCopy], total: 1 });
      mockJmapClient.getThreadMessages.mockResolvedValue(conversation);
      await renderApp();
      await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
      await pressText("Encrypted hello");
    }

    async function pressText(label: string) {
      await act(async () => {
        Array.from(container.querySelectorAll("button")).find((button) => button.textContent === label)?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    it("never sends a quick reply on a note to yourself to the rest of the conversation", async () => {
      const note = loaded({ from: [{ email: self }] });
      const earlier = loaded({ id: "mail-0", receivedAt: "2026-05-05T21:10:00.000Z", cc: [{ email: "cara@example.com" }] });
      mockJmapClient.getMessagesByIds.mockResolvedValue([note]);
      await openMessage(note, [earlier, note]);
      await waitForExpectation(() => expect(container.querySelector('[data-testid="conversation-strip"]')?.textContent).toContain("bob@example.com"));
      await pressText("Send reply");
      await waitForExpectation(() =>
        expect({ sentTo: mockJmapClient.sendMessage.mock.calls.map(([, input]) => input.to), draft: getMailComposeBridge()?.getDraft() }).toEqual({
          sentTo: [],
          draft: expect.objectContaining({ to: "", cc: "", composeMode: "reply" }),
        }),
      );
    });

    it("sends a quick reply from the plus address the message reached, to whom Reply-To names", async () => {
      const message = loaded({ to: [{ email: "alice+shop@solace.onl" }], replyTo: [{ email: "desk@example.com" }, { email: "ann@example.com" }] });
      mockJmapClient.getMessagesByIds.mockResolvedValue([message]);
      await openMessage(message);
      await pressText("Send reply");
      await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1));
      expect(mockJmapClient.sendMessage.mock.calls[0]?.[1]).toMatchObject({ fromEmail: "alice+shop@solace.onl", to: ["desk@example.com", "ann@example.com"] });
    });

    it("offers no reply to a message that didn't load, since only the loaded one names a masked address", async () => {
      const { bodyValues: _bodyValues, textBody: _textBody, ...listCopy } = loaded({});
      mockJmapClient.getMessagesByIds.mockRejectedValue(new Error("Offline"));
      await openMessage(loaded({}), [listCopy as ReturnType<typeof loaded>]);
      await waitForExpectation(() => expect(mockToastError).toHaveBeenCalled());
      mockToastError.mockClear();
      for (const key of ["r", "R", "f"]) {
        await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
      }
      await pressText("Send reply");
      expect(container.querySelector('input[placeholder="Subject"]')).toBeNull();
      expect(mockToastError.mock.calls.map(([text]) => text)).toEqual(Array(3).fill("This message didn't load. Open it again first."));
      expect(mockJmapClient.sendMessage).not.toHaveBeenCalled();
    });

    it("answers from the thread's copy when the list row holds no text, in the folder the row names", async () => {
      const message = loaded({ mailboxIds: { "inbox-1": true }, keywords: {} });
      queryClient.setQueryData(mailQueryKeys.threadMessages("thread-1"), [{ ...message, mailboxIds: { "archive-1": true } }]);
      mockJmapClient.getMessagesByIds.mockRejectedValue(new Error("Offline"));
      await openMessage(message);
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true })));
      await waitForExpectation(() => expect(JSON.stringify(getMailComposeBridge()?.getDraft())).toContain("Hello Alice"));
      expect(getMailComposeBridge()?.getDraft()?.replyContext?.sourceMessage).toMatchObject({ mailboxIds: { "inbox-1": true } });
      expect(mockToastError).not.toHaveBeenCalled();
    });

    describe("while another encrypted message is being decrypted", () => {
      const armored = (name: string) => `-----BEGIN PGP MESSAGE-----\n\n${name}\n-----END PGP MESSAGE-----`;
      const encrypted = (id: string, name: string, subject: string) =>
        loaded({
          id, threadId: `thread-${id}`, subject, from: [{ email: `${name}@example.com`, name }],
          bodyValues: { text: { value: armored(name) } },
        });
      const cara = encrypted("mail-1", "cara", "Encrypted hello");
      const dan = encrypted("mail-2", "dan", "Second message");
      let finishDan: () => void = () => undefined;

      beforeEach(async () => {
        const messages = [cara, dan];
        const rows = messages.map(({ bodyValues: _bodyValues, textBody: _textBody, ...row }) => row);
        mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: rows, total: 2 });
        mockJmapClient.getMessagesByIds.mockImplementation(async (_session, ids) => messages.filter(({ id }) => ids.includes(id)));
        mockJmapClient.getThreadMessages.mockImplementation(async (_session, threadId) => messages.filter((message) => message.threadId === threadId));
        mockWorkerClient.decryptMessage.mockImplementation(async (input) => {
          const isDan = input.senderEmail === "dan@example.com";
          if (isDan) await new Promise<void>((resolve) => { finishDan = resolve; });
          return { plaintext: isDan ? "Words from Dan" : "Words from Cara", hasVerifiedSignature: false, signatureVerificationState: "not_signed" };
        });
        await renderApp();
        await waitForExpectation(() => expect(container.textContent).toContain("Second message"));
        await pressText("Encrypted hello");
        await waitForExpectation(() => expect(container.querySelector("[data-mail-read-state] output")?.textContent).toBe("Words from Cara"));
        await pressText("Second message");
        await waitForExpectation(() => expect(mockWorkerClient.decryptMessage.mock.calls.some(([{ senderEmail }]) => senderEmail === "dan@example.com")).toBe(true));
      });

      const pressKey = (key: string) => () => act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

      it.each([
        ["r", pressKey("r")],
        ["R", pressKey("R")],
        ["f", pressKey("f")],
        ["Reply", () => pressText("Reply")],
        ["Reply all", () => pressText("Reply all")],
        ["Send reply", () => pressText("Send reply")],
      ])("never quotes the message opened before (%s)", async (_label, answer) => {
        const written = () => JSON.stringify([getMailComposeBridge()?.getDraft() ?? null, mockJmapClient.sendMessage.mock.calls.map(([, input]) => input)]);
        await answer();
        expect(written()).not.toContain("Words from Cara");
        expect(container.querySelector("[data-mail-read-state] output")?.textContent).toBe("");
        expect(container.querySelector('input[placeholder="Subject"]')).toBeNull();
        expect(mockJmapClient.sendMessage).not.toHaveBeenCalled();
        expect(mockToastError).not.toHaveBeenCalled();

        await act(async () => finishDan());
        await waitForExpectation(() => expect(container.querySelector("[data-mail-read-state] output")?.textContent).toBe("Words from Dan"));
        await answer();
        await waitForExpectation(() => expect(written()).toContain("Words from Dan"));
      });
    });
  });

  it("asks to try an unanswered quick reply again in the same scope, without a draft it never had or sealing it twice", async () => {
    mockJmapClient.sendMessage.mockImplementationOnce(async (_session, input) => {
      getMailSendAttemptStore("account").get(input.sendScope, "me@solace.test").mayHaveSubmitted = true;
      throw new Error(UNKNOWN_SUBMISSION);
    });
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    const press = (label: string) =>
      act(async () => {
        Array.from(container.querySelectorAll("button")).find((button) => button.textContent === label)?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await press("Encrypted hello");
    await press("Send reply");
    await waitForExpectation(() => expect(mockToastError.mock.calls.map(([message]) => message)).toEqual([UNKNOWN_SUBMISSION_WITHOUT_DRAFT]));
    mockWorkerClient.encryptForRecipients.mockClear();
    await press("Send reply");
    await waitForExpectation(() => expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(2));
    const [first, second] = mockJmapClient.sendMessage.mock.calls.map(([, input]) => [input.sendScope, input.contentFingerprint]);
    expect(second).toEqual(first);
    expect(mockWorkerClient.encryptForRecipients).not.toHaveBeenCalled();
  });

  it("holds a quick reply for the undo window and reopens it in the composer when it is undone", async () => {
    mockJmapClient.syncMailServerPolicy.mockResolvedValue({ ...resolveMailServerPolicy({}), maxDelayedSendSeconds: 600 });
    mockJmapClient.sendMessage.mockResolvedValueOnce({ emailId: "sealed-copy", threadId: null, submissionId: "queued" });
    mockJmapClient.cancelHeldSubmission.mockResolvedValueOnce("canceled");
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    await clickButton("Encrypted hello");
    await clickButton("Send reply");
    await waitForExpectation(() => expect(mockToast.mock.calls.map(([title]) => title)).toContain("Sending…"));
    expect(mockJmapClient.sendMessage.mock.calls[0]?.[1].hold).toEqual({ forSeconds: 5 });
    const action = mockToast.mock.calls.find(([title]) => title === "Sending…")?.[1]?.action;
    if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Undo");
    await act(async () => { Reflect.apply(action.onClick, action, []); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitForExpectation(() => expect(getMailComposeBridge()?.getDraft()).toMatchObject({
      to: "bob@solace.onl", subject: "Re: Encrypted hello", body: expect.stringContaining("Thanks!"), plainTextMode: true,
    }));
    expect(getMailComposeBridge()?.getDraftIdRef()).toBe("sealed-copy");
    expect(container.textContent).not.toContain("alice@solace.onl|Re: Encrypted hello|Thanks!");
  });

  it("names a refused send and a failed folder load in its own words, never the mail server's", async () => {
    mockJmapClient.sendMessage.mockRejectedValueOnce(new MailServerError("Rejected peer@solace.test [forbidden]", "forbidden"));
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    const press = (label: string) =>
      act(async () => {
        Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes(label))?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    const shown = () => mockToastError.mock.calls.map(([message]) => message);
    await press("Encrypted hello");
    await press("Send reply");
    await waitForExpectation(() => expect(shown()).toEqual(["Could not send reply."]));

    mockJmapClient.getMailboxMessages.mockRejectedValueOnce(
      new JmapHttpStatusError(502, "JMAP request failed with status 502: <html>Bad gateway</html>"),
    );
    await press("Junk Mail");
    await waitForExpectation(() => expect(shown()).toEqual(["Could not send reply.", "Could not load messages."]));
  });

  it.each([false, true])("says who will not get a reply until the notice is closed, edited after it was sent: %p", async (edited) => {
    if (edited) mockJmapClient.sendMessage.mockRejectedValueOnce(new EarlierVersionSentError(["gone@example.com"]));
    else mockJmapClient.sendMessage.mockResolvedValueOnce({ emailId: "sent", threadId: null, submissionId: "submission", refusedRecipients: ["gone@example.com"] });
    await renderApp();
    await waitForExpectation(() => expect(container.textContent).toContain("Encrypted hello"));
    for (const label of ["Encrypted hello", "Send reply"]) {
      await act(async () => {
        Array.from(container.querySelectorAll("button")).find((button) => button.textContent === label)?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    await waitForExpectation(() =>
      expect(mockToastError.mock.calls).toEqual([
        ...(edited ? [[EARLIER_VERSION, expect.anything()]] : []),
        [refusedRecipientsNotice(["gone@example.com"]), expect.objectContaining({ duration: Infinity })],
      ]),
    );
    expect(mockJmapClient.sendMessage).toHaveBeenCalledTimes(1);
  });

  describe("keyword edits against server answers that were read earlier", () => {
    /** What the fake server holds; reads answer from it at the moment they are asked. */
    let serverKeywords: Record<string, Record<string, boolean>>;

    function deferred<T>() {
      let resolve: (value: T) => void = () => undefined;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    const row = (id: string, keywords: Record<string, boolean> = {}) => ({
      id,
      subject: id === "mail-1" ? "Encrypted hello" : "Second message",
      from: [{ email: "bob@solace.onl", name: "Bob" }],
      receivedAt:
        id === "mail-1" ? "2026-05-06T21:10:00.000Z" : "2026-05-06T20:10:00.000Z",
      preview: "Hello Alice",
      keywords,
      mailboxIds: { "inbox-1": true } as Record<string, boolean>,
    });

    const synced = (records: ReturnType<typeof row>[], destroyed: string[] = [], states = { email: "e1", mailbox: "m1" }) => ({
      states,
      changes: { email: { records, destroyed }, mailbox: nothing },
    });

    function latestRealtimeInput() {
      const { useMailRealtime } = jest.requireMock<
        typeof import("@/hooks/use-mail-realtime")
      >("@/hooks/use-mail-realtime");
      const input = jest.mocked(useMailRealtime).mock.calls.at(-1)?.[0];
      if (!input) throw new Error("The realtime hook was not mounted");
      return input;
    }

    async function runSync() {
      const { onChange } = latestRealtimeInput();
      await act(async () => {
        await onChange();
      });
    }

    async function deliverSync(records: ReturnType<typeof row>[], destroyed: string[] = []) {
      mockReadMailSync.mockResolvedValueOnce(synced(records, destroyed));
      await runSync();
    }

    const listRow = (id: string) =>
      container.querySelector<HTMLElement>(`[data-message-row="${id}"]`);
    const isUnread = (id = "mail-1") => listRow(id)?.dataset.unread === "true";
    const isStarred = (id = "mail-1") => listRow(id)?.dataset.starred === "true";
    const confirmingReads = () =>
      mockJmapClient.getMessagesByIds.mock.calls.filter(
        (call: unknown[]) =>
          (call[2] as { includeBodies?: boolean } | undefined)?.includeBodies === false,
      );

    async function press(label: string) {
      const button = container.querySelector<HTMLButtonElement>(
        `[aria-label="${label}"]`,
      );
      if (!button) throw new Error(`No "${label}" control`);
      await act(async () => {
        button.click();
      });
    }

    async function refresh() {
      await act(async () => {
        container
          .querySelector('[data-test="mailbox-filter"]')
          ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
        (candidate) => candidate.textContent?.trim() === "Refresh",
      );
      if (!item) throw new Error("No Refresh item");
      await act(async () => item.click());
    }

    async function openInbox(
      messages: ReturnType<typeof row>[],
      strict = false,
    ) {
      serverKeywords = Object.fromEntries(
        messages.map((message) => [message.id, { ...message.keywords }]),
      );
      mockJmapClient.getMailboxMessages.mockResolvedValue({
        messages,
        total: messages.length,
      });
      mockJmapClient.getMessagesByIds.mockImplementation(
        async (...args: unknown[]) =>
          (args[1] as string[]).map((id) => ({
            ...row(id, { ...serverKeywords[id] }),
            // A reader fetch must come back with a body, or the app keeps asking for one.
            textBody: [{ partId: "text" }],
            bodyValues: { text: { value: "Hello Alice" } },
          })),
      );
      await renderApp(false, strict);
      await waitForExpectation(() =>
        expect(listRow("mail-1")).not.toBeNull(),
      );
    }

    const readerOpen = () => container.querySelector('[aria-label="Close message"]') !== null;
    const listedIds = () =>
      Array.from(container.querySelectorAll<HTMLElement>("[data-message-row]"), (item) => item.dataset.messageRow);

    async function openRow(id: string) {
      await act(async () => listRow(id)?.querySelector("button")?.click());
      await waitForExpectation(() => expect(readerOpen()).toBe(true));
    }

    async function pressUndo() {
      const action = mockToast.mock.calls.find(([title]) => title === "Moved to trash")?.[1]?.action;
      if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Undo");
      expect(action.label).toBe("Undo");
      await act(async () => { Reflect.apply(action.onClick, action, []); });
    }

    it("offers to block or allow others, never the owner, and says whether the mail is in Spam", async () => {
      await openInbox([
        row("mail-1"),
        { ...row("mail-2"), from: [{ email: "eve@shop.test", name: "Eve" }], mailboxIds: { "junk-1": true } },
        { ...row("mail-3"), from: [{ email: "Alice@solace.onl", name: "Alice" }] },
      ]);
      const request = () =>
        JSON.parse(container.querySelector<HTMLElement>("[data-sender-request]")?.dataset.senderRequest ?? "null") as unknown;
      await press("Block or allow mail-1");
      await waitForExpectation(() => expect(request()).toEqual({ email: "bob@solace.onl", inSpam: false }));
      await press("Block or allow mail-2");
      expect(request()).toEqual({ email: "eve@shop.test", inSpam: true });
      expect(container.querySelector('[aria-label="Block or allow mail-3"]')).toBeNull();
    });

    it("counts from the last state it showed, and never past a sync that failed", async () => {
      await openInbox([row("mail-1")]);
      const next = { email: "e2", mailbox: "m2" };
      mockReadMailSync.mockResolvedValueOnce(synced([row("mail-2")], [], next));
      await runSync();
      mockReadMailSync.mockRejectedValueOnce(new Error("offline"));
      await expect(runSync()).rejects.toThrow("offline");
      await runSync();
      expect(mockReadMailSync.mock.calls.map(([, , since]) => since)).toEqual([null, next, next]);
      expect(listedIds()).toEqual(["mail-1", "mail-2"]);
    });

    it("reads the open folder and the folder list again when it can't tell what changed", async () => {
      await openInbox([row("mail-1"), row("mail-2")]);
      const folders = () => Array.from(container.querySelectorAll("nav button"), (button) => button.textContent);
      expect(folders()).toContain("Junk Mail");
      mockReadMailSync.mockResolvedValueOnce({ states: { email: "e9", mailbox: "m9" }, changes: null });
      mockJmapClient.getMailboxes.mockResolvedValueOnce([
        { id: "inbox-1", name: "Inbox", role: "inbox" },
        { id: "receipts", name: "Receipts" },
      ]);
      mockJmapClient.getMailboxMessageFlags.mockResolvedValueOnce({ flags: ["mail-3", "mail-1"].map((id) => ({ id, keywords: {} })), hasMore: false });
      await runSync();
      await waitForExpectation(() => expect(listedIds().sort()).toEqual(["mail-1", "mail-3"]));
      expect(folders()).toContain("Receipts");
      expect(folders()).not.toContain("Junk Mail");
    });

    it("rechecks every row it holds when it can't tell what changed, not only the first page", async () => {
      const ids = Array.from({ length: 60 }, (_, index) => `mail-${index + 1}`);
      await openInbox(ids.map((id) => row(id)));
      mockReadMailSync.mockResolvedValueOnce({ states: { email: "e9", mailbox: "m9" }, changes: null });
      const left = ids.filter((id) => id !== "mail-60");
      mockJmapClient.getMailboxMessageFlags.mockImplementationOnce(async (_session, _mailbox, options) => ({
        flags: left.slice(0, options?.limit).map((id) => ({ id, keywords: {} })),
        hasMore: left.length > (options?.limit ?? 0),
      }));
      await runSync();
      expect(mockJmapClient.getMailboxMessageFlags.mock.calls.at(-1)?.[2]).toEqual({ limit: 60 });
      expect(listedIds()).not.toContain("mail-60");
    });

    it("keeps its folders and asks again when the folder list came back empty", async () => {
      await openInbox([row("mail-1")]);
      mockReadMailSync.mockResolvedValueOnce({ states: { email: "e9", mailbox: "m9" }, changes: null });
      mockJmapClient.getMailboxes.mockResolvedValueOnce([]);
      await expect(runSync()).rejects.toThrow("The folder list could not be read.");
      expect(container.querySelector("nav")?.textContent).toContain("Junk Mail");
      await runSync();
      expect(mockReadMailSync.mock.calls.at(-1)?.[2]).toBeNull();
    });

    it("gives up on a sync that hangs, so the next one runs and the late answer is dropped", async () => {
      await openInbox([row("mail-1")]);
      const hung = deferred<ReturnType<typeof synced>>();
      mockReadMailSync.mockReturnValueOnce(hung.promise).mockResolvedValueOnce(synced([row("mail-2")], [], { email: "e3", mailbox: "m3" }));
      const limit = new AbortController();
      const timeout = jest.spyOn(AbortSignal, "timeout").mockReturnValueOnce(limit.signal);
      const { onChange } = latestRealtimeInput();
      const first = expect(onChange()).rejects.toThrow("Mail did not answer in time.");
      await act(async () => undefined);
      expect(timeout).toHaveBeenLastCalledWith(30_000);
      const second = onChange();
      await act(async () => {
        limit.abort(new Error("Mail did not answer in time."));
        await first;
        await second;
      });
      timeout.mockRestore();
      await act(async () => hung.resolve(synced([row("mail-3")], [], { email: "e2", mailbox: "m2" })));
      expect(listedIds()).toEqual(["mail-1", "mail-2"]);
      await runSync();
      expect(mockReadMailSync.mock.calls.at(-1)?.[2]).toEqual({ email: "e3", mailbox: "m3" });
    });

    describe("opening drafts", () => {
      const draft = (id: string) => ({ ...row(id, { $draft: true, $seen: true }), subject: id, to: [{ email: "ann@example.com" }] });
      const loaded = (id: string) => ({ ...draft(id), textBody: [{ partId: "text" }], bodyValues: { text: { value: `Text of ${id}` } } });
      const open = (id: string) => act(async () => listRow(id)?.querySelector("button")?.click());
      const shown = () => getMailComposeBridge()?.getDraft().subject;

      it("opens a draft that is already loaded in place of the one shown", async () => {
        await openInbox([row("mail-1"), loaded("draft-1"), loaded("draft-2")]);
        await open("draft-1");
        await waitForExpectation(() => expect(shown()).toBe("draft-1"));
        await open("draft-2");
        await waitForExpectation(() => expect(shown()).toBe("draft-2"));
      });

      it.each([[["draft-1", "draft-2"]], [["draft-2", "draft-1"]]] as const)("opens the draft clicked last, loaded in the order %p", async (order) => {
        await openInbox([row("mail-1"), draft("draft-1"), draft("draft-2")]);
        const loading = { "draft-1": deferred<unknown[]>(), "draft-2": deferred<unknown[]>() };
        mockJmapClient.getMessagesByIds.mockReturnValueOnce(loading["draft-1"].promise).mockReturnValueOnce(loading["draft-2"].promise);
        await open("draft-1");
        await open("draft-2");
        for (const id of order) await act(async () => { loading[id].resolve([loaded(id)]); await new Promise((resolve) => setTimeout(resolve, 0)); });
        await waitForExpectation(() => expect(shown()).toBe("draft-2"));
      });

      it("never replaces a message started while the draft was loading", async () => {
        await openInbox([row("mail-1"), draft("draft-1")]);
        const slow = deferred<unknown[]>();
        mockJmapClient.getMessagesByIds.mockReturnValueOnce(slow.promise);
        await open("draft-1");
        await act(async () => getMailComposeBridge()?.seedNewMessage({ email: "carol@example.com", name: "Carol" }));
        await act(async () => { slow.resolve([loaded("draft-1")]); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(getMailComposeBridge()?.getDraft()).toMatchObject({ to: "Carol <carol@example.com>", subject: "" });
      });
    });

    it("writes a move at once and returns the oldest message to the end of the inbox on Undo", async () => {
      await openInbox([row("mail-1"), row("mail-2")]);
      await press("Trash mail-2");
      expect(listRow("mail-2")).toBeNull();
      expect(mockJmapClient.moveMessages).toHaveBeenCalledWith(expect.anything(), ["mail-2"], "trash-1");
      await pressUndo();
      expect(listedIds()).toEqual(["mail-1", "mail-2"]);
      expect(isUnread("mail-2")).toBe(true);
      expect(mockJmapClient.restoreMessageMailboxes).toHaveBeenCalledWith(
        expect.anything(), [{ id: "mail-2", mailboxIds: { "inbox-1": true } }], "trash-1",
      );
    });

    it("closes the open mail before the move answered, and keeps it out while its body and a sync still arrive", async () => {
      localStorage.setItem(MAIL_LIST_SETTINGS_STORAGE_KEY, JSON.stringify({ autoAdvance: "list" }));
      await openInbox([row("mail-1"), row("mail-2")]);
      const write = deferred<Awaited<ReturnType<StalwartJmapClient["moveMessages"]>>>();
      const body = deferred<unknown>();
      mockJmapClient.moveMessages.mockReturnValueOnce(write.promise);
      mockJmapClient.getMessagesByIds.mockReturnValueOnce(body.promise as Promise<any>);
      await act(async () => listRow("mail-1")?.querySelector("button")?.click());
      await press("Trash mail-1");
      expect(readerOpen()).toBe(false);
      expect(listedIds()).toEqual(["mail-2"]);

      await act(async () => body.resolve([{
        ...row("mail-1"), textBody: [{ partId: "text" }], bodyValues: { text: { value: "Hello Alice" } },
      }]));
      await deliverSync([row("mail-1"), row("mail-2")]);
      expect(listedIds()).toEqual(["mail-2"]);
      mockJmapClient.getMessagesByIds.mockResolvedValue([{ ...row("mail-1"), mailboxIds: { "trash-1": true } }]);
      await act(async () => write.resolve({ origins: [], moved: [], refused: [], error: null }));
      expect(listedIds()).toEqual(["mail-2"]);
    });

    it("moves on to the next mail unless the reading settings say otherwise", async () => {
      await openInbox([row("mail-1"), row("mail-2")]);
      await openRow("mail-1");
      await press("Trash mail-1");
      await waitForExpectation(() => expect(
        container.querySelector('[aria-label="Close message"]')?.nextElementSibling?.textContent,
      ).toBe("Second message"));
    });

    it("moves only the message picked inside a conversation, and leaves the reader as for any other", async () => {
      const received = { ...row("mail-1"), threadId: "thread-1" };
      const sent = { ...row("mail-3"), threadId: "thread-1", mailboxIds: { "sent-1": true } };
      mockJmapClient.getThreadMessages.mockResolvedValue([received, sent]);
      await openInbox([received, row("mail-2")]);
      await openRow("mail-1");
      await waitForExpectation(() => expect(container.querySelector('[aria-label="Pick mail-3"]')).not.toBeNull());
      await press("Pick mail-3");
      await press("Trash open message");
      expect(mockJmapClient.moveMessages).toHaveBeenCalledWith(expect.anything(), ["mail-3"], "trash-1");
      expect(listedIds()).toEqual(["mail-1", "mail-2"]);
      await waitForExpectation(() => expect(
        container.querySelector('[aria-label="Close message"]')?.nextElementSibling?.textContent,
      ).toBe("Second message"));
    });

    it("moves on past the message picked in a conversation when that one is next in the list", async () => {
      const first = { ...row("mail-1"), threadId: "thread-1" };
      const second = { ...row("mail-2"), threadId: "thread-1" };
      mockJmapClient.getThreadMessages.mockImplementation(async (_session, threadId) => (threadId === "thread-1" ? [first, second] : []));
      await openInbox([first, second, row("mail-3")]);
      await openRow("mail-1");
      await waitForExpectation(() => expect(container.querySelector('[aria-label="Pick mail-2"]')).not.toBeNull());
      await press("Pick mail-2");
      await press("Trash open message");
      expect(listedIds()).toEqual(["mail-1", "mail-3"]);
      await waitForExpectation(() => expect(
        container.querySelector('[aria-label="Close message"]')?.nextElementSibling?.textContent,
      ).toBe("Second message"));
      expect(isUnread("mail-3")).toBe(false);
    });

    it("reads the next page behind the last one that was loaded, whatever a sync brought below it", async () => {
      const at = (id: string, day: number) => ({ ...row(id), receivedAt: `2026-01-0${day}T10:00:00.000Z` });
      await openInbox([row("mail-1"), row("mail-2")]);
      mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [row("mail-1"), row("mail-2")], total: 5, hasMore: true });
      await refresh();
      // Put back in the inbox on another device.
      await deliverSync([at("mail-9", 1)]);
      expect(listedIds()).toEqual(["mail-1", "mail-2", "mail-9"]);

      mockJmapClient.getMailboxMessagesAfter.mockResolvedValueOnce({ messages: [at("mail-5", 5)], total: 5, hasMore: true });
      await press("Load more");
      mockJmapClient.getMailboxMessagesAfter.mockResolvedValueOnce({ messages: [at("mail-6", 4), at("mail-9", 1)], total: 5, hasMore: false });
      await press("Load more");
      expect(listedIds()).toEqual(["mail-1", "mail-2", "mail-5", "mail-6", "mail-9"]);
      expect(mockJmapClient.getMailboxMessagesAfter.mock.calls.map(([, folder, loaded]) => [folder, loaded.at(-1)?.id])).toEqual([
        ["inbox-1", "mail-2"],
        ["inbox-1", "mail-5"],
      ]);
      expect(container.querySelector('[aria-label="Load more"]')).toBeNull();
    });

    it("goes on loading older mail after some or all of what was loaded was moved away", async () => {
      await openInbox([row("mail-1"), row("mail-2")]);
      mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [row("mail-1"), row("mail-2")], total: 3, hasMore: true });
      await refresh();
      await press("Trash mail-2");
      expect(container.querySelector('[aria-label="Load more"]')).not.toBeNull();
      await press("Trash mail-1");
      expect(container.textContent).not.toContain("No messages");

      mockJmapClient.getMailboxMessagesAfter.mockResolvedValueOnce({ messages: [row("mail-3")], total: 1, hasMore: false });
      await press("Load more");
      expect(mockJmapClient.getMailboxMessagesAfter).toHaveBeenCalledWith(expect.anything(), "inbox-1", [], 25);
      expect(listedIds()).toEqual(["mail-3"]);
      expect(container.querySelector('[aria-label="Load more"]')).toBeNull();
    });

    describe("while the next page is on its way", () => {
      const openFirstPage = async (messages: ReturnType<typeof row>[]) => {
        await openInbox(messages);
        mockJmapClient.getMailboxMessages.mockResolvedValue({ messages, total: 9, hasMore: true });
        await refresh();
      };
      const reopenInbox = () =>
        act(async () => Array.from(container.querySelectorAll("button")).find(({ textContent }) => textContent === "Inbox")?.click());
      const pagesReadBehind = () =>
        mockJmapClient.getMailboxMessagesAfter.mock.calls.map(([, , loaded]) => loaded.at(-1)?.id);

      it.each([
        ["reopening the folder", async () => {
          mockJmapClient.getMailboxMessageFlags.mockResolvedValue({
            flags: ["mail-0", "mail-1"].map((id) => ({ id, keywords: {} })), hasMore: true,
          });
          mockJmapClient.getMessagesByIds.mockResolvedValue([{ ...row("mail-0"), receivedAt: "2026-05-07T08:00:00.000Z" }]);
          await reopenInbox();
        }],
        ["a manual refresh", async () => {
          mockJmapClient.getMailboxMessages.mockResolvedValue({
            messages: [{ ...row("mail-0"), receivedAt: "2026-05-07T08:00:00.000Z" }, row("mail-1")], total: 9, hasMore: true,
          });
          await refresh();
        }],
      ])("drops it when %s ended the list earlier, and reads behind the new end", async (_, replaceList) => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        const late = deferred<Awaited<ReturnType<StalwartJmapClient["getMailboxMessagesAfter"]>>>();
        mockJmapClient.getMailboxMessagesAfter.mockReturnValueOnce(late.promise);
        await press("Load more");
        await replaceList();
        const listed = listedIds();
        expect(listed.slice(0, 2)).toEqual(["mail-0", "mail-1"]);

        await act(async () => late.resolve({ messages: [{ ...row("mail-5"), receivedAt: "2026-01-05T10:00:00.000Z" }], total: 9, hasMore: false }));
        expect(listedIds()).toEqual(listed);
        mockJmapClient.getMailboxMessagesAfter.mockResolvedValueOnce({ messages: [row("mail-2")], total: 9, hasMore: true });
        await press("Load more");
        expect(pagesReadBehind()).toEqual(["mail-2", "mail-1"]);
        expect(listedIds()).toEqual(["mail-0", "mail-1", "mail-2"]);
      });

      it.each(["reopening the folder", "a manual refresh"])("does not bring back mail that %s no longer found, though the list ends where it did", async (way) => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        const late = deferred<Awaited<ReturnType<StalwartJmapClient["getMailboxMessagesAfter"]>>>();
        mockJmapClient.getMailboxMessagesAfter.mockReturnValueOnce(late.promise);
        await press("Load more");
        mockJmapClient.getMailboxMessageFlags.mockResolvedValue({
          flags: ["mail-1", "mail-2"].map((id) => ({ id, keywords: {} })), hasMore: false,
        });
        mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [row("mail-1"), row("mail-2")], total: 2, hasMore: false });
        await (way === "a manual refresh" ? refresh() : reopenInbox());
        await act(async () => late.resolve({ messages: [{ ...row("mail-5"), receivedAt: "2026-01-05T10:00:00.000Z" }], total: 3, hasMore: false }));
        expect(listedIds()).toEqual(["mail-1", "mail-2"]);
      });

      it("does not bring back mail that was moved here before and is gone after a refresh", async () => {
        await openFirstPage([row("mail-1"), row("mail-2"), row("mail-3")]);
        await press("Trash mail-3");
        mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [row("mail-1"), row("mail-2")], total: 3, hasMore: true });
        await refresh();
        const late = deferred<Awaited<ReturnType<StalwartJmapClient["getMailboxMessagesAfter"]>>>();
        mockJmapClient.getMailboxMessagesAfter.mockReturnValueOnce(late.promise);
        await press("Load more");
        mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [row("mail-1"), row("mail-2")], total: 2, hasMore: false });
        await refresh();
        // Another device had put it back in the inbox when the page was read, and deleted it since.
        await act(async () => late.resolve({ messages: [row("mail-3")], total: 3, hasMore: false }));
        expect(listedIds()).toEqual(["mail-1", "mail-2"]);
        expect(pagesReadBehind()).toEqual(["mail-2"]);
      });

      it("reads behind the last mail that was loaded, not behind other mail of the same second", async () => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        await deliverSync([row("mail-9")]);
        expect(listedIds()).toEqual(["mail-1", "mail-2", "mail-9"]);
        mockJmapClient.getMailboxMessagesAfter.mockResolvedValue({ messages: [], total: 9, hasMore: true });
        await press("Load more");
        await press("Trash mail-2");
        await press("Load more");
        expect(pagesReadBehind()).toEqual(["mail-2", "mail-1"]);
      });

      it("does not say that a page failed which a refresh made obsolete", async () => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        const late = deferred<void>();
        mockJmapClient.getMailboxMessagesAfter.mockReturnValueOnce(late.promise.then(() => Promise.reject(new MailServerError("serverFail"))));
        await press("Load more");
        await refresh();
        mockToastError.mockClear();
        await act(async () => late.resolve());
        expect(mockToastError).not.toHaveBeenCalled();
        expect(container.querySelector('[aria-label="Load more"]')?.getAttribute("data-failed")).toBe("false");
      });

      it("waits after a failed page until mail answers again, and says that it stopped", async () => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        const answerAgain = () => act(async () => {
          reportReachability("mail", false);
          reportReachability("mail", true);
        });
        mockJmapClient.getMailboxMessagesAfter.mockRejectedValueOnce(new MailServerError("serverFail"));
        await press("Load more");
        expect(container.querySelector('[aria-label="Load more"]')?.getAttribute("data-failed")).toBe("true");
        expect(mockToastError).toHaveBeenLastCalledWith("Could not load more messages. Refresh to try again.", expect.objectContaining({ id: "mail-load-more" }));
        mockJmapClient.getMailboxMessagesAfter.mockResolvedValueOnce({ messages: [{ ...row("mail-5"), receivedAt: "2026-01-05T10:00:00.000Z" }], total: 9, hasMore: true });
        await answerAgain();
        expect(listedIds()).toEqual(["mail-1", "mail-2", "mail-5"]);
        expect(container.querySelector('[aria-label="Load more"]')?.getAttribute("data-failed")).toBe("false");
        await answerAgain();
        expect(pagesReadBehind()).toEqual(["mail-2", "mail-2"]);
      });

      it("leaves it to the connection card to say that a page failed while that is shown", async () => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        mockToastError.mockClear();
        mockJmapClient.getMailboxMessagesAfter.mockRejectedValue(new MailServerError("serverFail"));
        await act(async () => reportReachability("mail", false));
        await press("Load more");
        await act(async () => reportReachability("mail", true));
        expect(pagesReadBehind()).toEqual(["mail-2", "mail-2"]);
        expect(container.querySelector('[aria-label="Load more"]')?.getAttribute("data-failed")).toBe("true");
        expect(mockToastError).not.toHaveBeenCalled();
      });

      it("loads ahead again once the list was refreshed after a failed page", async () => {
        await openFirstPage([row("mail-1"), row("mail-2")]);
        mockJmapClient.getMailboxMessagesAfter.mockRejectedValueOnce(new MailServerError("serverFail"));
        await press("Load more");
        expect(container.querySelector('[aria-label="Load more"]')?.getAttribute("data-failed")).toBe("true");
        await refresh();
        expect(container.querySelector('[aria-label="Load more"]')?.getAttribute("data-failed")).toBe("false");
      });
    });

    it.each([
      ["from Drafts", "drafts-1", [], []],
      ["from Trash when it was opened there", "trash-1", [], []],
      ["without a word when it is gone already", "drafts-1", [{ id: "mail-2", mailboxIds: {} }], []],
      ["not when it was moved elsewhere, and says so", "drafts-1", [{ id: "mail-2", mailboxIds: { "trash-1": true } }],
        ["Nothing was deleted, because this mail was moved or deleted elsewhere."]],
    ])("discards a draft %s", async (_, folder, left, said) => {
      await openInbox([row("mail-1"), { ...row("mail-2"), mailboxIds: { [folder]: true } }]);
      mockJmapClient.destroyMessagesIn.mockResolvedValueOnce(left);
      await act(async () => getComposeCloseActionsRef().current?.discardDraft?.("mail-2"));
      expect(mockJmapClient.destroyMessagesIn.mock.calls).toEqual([[expect.anything(), ["mail-2"], folder]]);
      expect(mockToast.mock.calls.map(([title]) => title)).toEqual(said);
      expect(listedIds()).toEqual(said.length > 0 ? ["mail-1", "mail-2"] : ["mail-1"]);
    });

    it("takes a discarded draft that was found with a search out of the results", async () => {
      await openInbox([row("mail-1")]);
      let isDeleted = false;
      mockJmapClient.searchMailboxMessages.mockImplementation(async () => ({ messages: isDeleted ? [] : [row("mail-2")], total: 0 }));
      setInputValue(await openMailboxSearch(), "Second");
      await waitForExpectation(() => expect(listedIds()).toEqual(["mail-2"]));
      mockJmapClient.destroyMessagesIn.mockImplementationOnce(async () => {
        isDeleted = true;
        return [];
      });
      await act(async () => getComposeCloseActionsRef().current?.discardDraft?.("mail-2"));
      await waitForExpectation(() => expect(listedIds()).toEqual([]));
    });

    it("asks before the tab closes while a move is still being written", async () => {
      const write = deferred<Awaited<ReturnType<StalwartJmapClient["moveMessages"]>>>();
      mockJmapClient.moveMessages.mockReturnValueOnce(write.promise);
      const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
      await openInbox([row("mail-1"), row("mail-2")]);
      expect(asks()).toBe(false);
      await press("Trash mail-1");
      expect(asks()).toBe(true);
      await act(async () => write.resolve({ origins: [], moved: ["mail-1"], refused: [], error: null }));
      expect(asks()).toBe(false);
    });

    it("leaves mail read that is moved before the server took the read mark", async () => {
      localStorage.setItem(MAIL_LIST_SETTINGS_STORAGE_KEY, JSON.stringify({ autoAdvance: "list", markAsReadDelay: "instant" }));
      const read = deferred<void>();
      mockJmapClient.markAsRead.mockReturnValueOnce(read.promise);
      await openInbox([row("mail-1"), row("mail-2")]);
      await openRow("mail-1");
      await waitForExpectation(() => expect(isUnread("mail-1")).toBe(false));
      await press("Trash mail-1");
      await act(async () => read.resolve());
      await pressUndo();
      expect(isUnread("mail-1")).toBe(false);
      expect(mockJmapClient.markAsUnread).not.toHaveBeenCalled();
    });

    it("destroys mail in Trash only after the server did, without an Undo", async () => {
      await openInbox([row("mail-1"), row("mail-2")]);
      const inTrash = (id: string) => ({ ...row(id), mailboxIds: { "trash-1": true } });
      mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [inTrash("mail-1"), inTrash("mail-2")], total: 2 });
      await act(async () => {
        Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Trash")?.click();
      });
      const destroy = deferred<{ id: string; mailboxIds: Record<string, boolean> }[]>();
      mockJmapClient.destroyMessagesIn.mockReturnValueOnce(destroy.promise);
      await press("Trash mail-2");
      expect(listedIds()).toEqual(["mail-1", "mail-2"]);
      expect(mockToast).not.toHaveBeenCalled();

      await act(async () => destroy.resolve([]));
      expect(listedIds()).toEqual(["mail-1"]);
      expect(mockJmapClient.moveMessages).not.toHaveBeenCalled();
      expect(mockToast.mock.calls).toEqual([["Message deleted."]]);
    });

    it("takes a found mail out of the results at once and brings it back on Undo, here or on another device", async () => {
      await openInbox([row("mail-1")]);
      let isInInbox = true;
      mockJmapClient.searchMailboxMessages.mockImplementation(async () => ({ messages: isInInbox ? [row("mail-2")] : [], total: 0 }));
      const trash = async () => {
        isInInbox = false;
        return { origins: [{ id: "mail-2", mailboxIds: { "inbox-1": true } }], moved: ["mail-2"], refused: [], error: null };
      };
      mockJmapClient.moveMessages.mockImplementationOnce(trash).mockImplementationOnce(trash);
      mockJmapClient.restoreMessageMailboxes.mockImplementationOnce(async () => {
        isInInbox = true;
        return [];
      });
      setInputValue(await openMailboxSearch(), "Second");
      await waitForExpectation(() => expect(listedIds()).toEqual(["mail-2"]));
      await press("Trash mail-2");
      expect(listedIds()).toEqual([]);
      await pressUndo();
      await waitForExpectation(() => expect(listedIds()).toEqual(["mail-2"]));

      await press("Trash mail-2");
      await waitForExpectation(() => expect(listedIds()).toEqual([]));
      isInInbox = true;
      setInputValue(await openMailboxSearch(), "Second m");
      await waitForExpectation(() => expect(listedIds()).toEqual(["mail-2"]));
    });

    it("leaves mail in Trash that was deleted while the Archive folder was still being created", async () => {
      await openInbox([row("mail-1"), row("mail-2")]);
      const created = deferred<Awaited<ReturnType<StalwartJmapClient["ensureArchiveMailbox"]>>>();
      mockJmapClient.ensureArchiveMailbox.mockReturnValueOnce(created.promise);
      await press("Archive mail-2");
      await press("Trash mail-2");
      await act(async () => created.resolve({ id: "archive-1", name: "Archive", role: "archive" }));
      expect(mockJmapClient.moveMessages.mock.calls.map(([, ids, target]) => [ids, target])).toEqual([[["mail-2"], "trash-1"]]);
      expect(mockToast.mock.calls.map(([title]) => title)).toEqual(["Moved to trash"]);
    });

    it("checks a signed message delivered with its body by realtime sync without refetching it", async () => {
      await openInbox([row("mail-1")]);
      const signed = {
        ...row("mail-2", { $seen: true }),
        from: [{ email: "sender@example.test", name: "Sender" }],
        blobId: "synced-blob", size: 1024,
        bodyStructure: {
          type: "multipart/signed",
          subParts: [{ type: "text/plain" }, { type: "application/pgp-signature" }],
        },
        textBody: [{ partId: "t" }],
        bodyValues: { t: { value: "Preview" } },
      };
      mockJmapClient.getBlobAsText.mockResolvedValue("Signed source from sync");
      mockWorkerClient.decryptMessage.mockResolvedValue({
        plaintext: "Signed text", signatureVerificationState: "verified", hasVerifiedSignature: true,
      });
      await deliverSync([signed]);
      await waitForExpectation(() => expect(listRow(signed.id)).not.toBeNull());
      const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === signed.subject);
      await act(async () => button?.click());
      await waitForExpectation(() => expect(mockWorkerClient.decryptMessage).toHaveBeenCalledWith(
        expect.objectContaining({ rawMime: "Signed source from sync", senderEmail: "sender@example.test" }),
      ));
      expect(mockJmapClient.getMessagesByIds.mock.calls.filter(
        ([, ids, options]) => ids.includes(signed.id) && options?.includeBodies !== false,
      )).toHaveLength(0);
    });

    it("keeps a star through a sync snapshot read before the write, in flight or already answered", async () => {
      await openInbox([row("mail-1")]);
      const write = deferred<void>();
      mockJmapClient.toggleFlagged.mockReturnValueOnce(write.promise);

      await press("Toggle star mail-1");
      expect(isStarred()).toBe(true);
      await deliverSync([row("mail-1")]);
      expect(isStarred()).toBe(true);
      expect(confirmingReads()).toHaveLength(0);

      serverKeywords["mail-1"] = { $flagged: true };
      await act(async () => {
        write.resolve();
      });
      await waitForExpectation(() => expect(confirmingReads()).toHaveLength(1));
      expect(isStarred()).toBe(true);

      await deliverSync([row("mail-1")]);
      await waitForExpectation(() => expect(confirmingReads()).toHaveLength(2));
      expect(isStarred()).toBe(true);
    });

    it("keeps a message unread through an earlier snapshot, then shows another device marking it read", async () => {
      await openInbox([row("mail-1", { $seen: true })]);
      expect(isUnread()).toBe(false);
      const write = deferred<void>();
      mockJmapClient.bulkMarkAsUnread.mockReturnValueOnce(write.promise);

      await press("Mark unread mail-1");
      expect(isUnread()).toBe(true);
      await deliverSync([row("mail-1", { $seen: true })]);
      expect(isUnread()).toBe(true);

      serverKeywords["mail-1"] = {};
      await act(async () => {
        write.resolve();
      });
      await deliverSync([row("mail-1", { $seen: true })]);
      await waitForExpectation(() =>
        expect(confirmingReads().length).toBeGreaterThan(0),
      );
      expect(isUnread()).toBe(true);

      serverKeywords["mail-1"] = { $seen: true, $flagged: true };
      await deliverSync([row("mail-1", { $seen: true, $flagged: true })]);
      await waitForExpectation(() => expect(isUnread()).toBe(false));
      expect(isStarred()).toBe(true);
    });

    it("shows a message as read again and says why when the server refuses to mark it unread", async () => {
      await openInbox([row("mail-1", { $seen: true })]);
      mockJmapClient.bulkMarkAsUnread.mockRejectedValueOnce(new Error("The mail server refused it."));
      await press("Mark unread mail-1");
      await waitForExpectation(() => expect(mockToastError).toHaveBeenCalledWith("The mail server refused it.", expect.anything()));
      expect(isUnread()).toBe(false);
    });

    it("refreshes from the button before the filter menu and disables it until the mailbox sync finishes", async () => {
      await openInbox([row("mail-1")]);
      const refreshButton = container.querySelector<HTMLButtonElement>('[data-test="mailbox-refresh"]');
      if (!refreshButton) throw new Error("Missing mailbox refresh button");
      const buttons = Array.from(container.querySelectorAll("[data-test^=mailbox-]"));
      expect(buttons[buttons.indexOf(refreshButton) + 1]?.getAttribute("data-test")).toBe("mailbox-filter");
      const policy = deferred<null>();
      const sync = deferred<ReturnType<typeof synced>>();
      mockJmapClient.syncMailServerPolicy.mockReturnValueOnce(policy.promise);
      mockJmapClient.getMailboxMessages.mockResolvedValueOnce({ messages: [row("mail-2"), row("mail-1")], total: 2 });
      mockReadMailSync.mockReturnValueOnce(sync.promise);
      await press("Refresh");
      expect(refreshButton.disabled).toBe(true);
      expect(refreshButton.getAttribute("aria-busy")).toBe("true");
      const policyLoads = mockJmapClient.syncMailServerPolicy.mock.calls.length;
      await press("Refresh");
      expect(mockJmapClient.syncMailServerPolicy).toHaveBeenCalledTimes(policyLoads);
      await act(async () => policy.resolve(null));
      await waitForExpectation(() => expect(listRow("mail-2")).not.toBeNull());
      expect(refreshButton.disabled).toBe(true);
      await act(async () => sync.resolve(synced([])));
      await waitForExpectation(() => expect(refreshButton.disabled).toBe(false));
    });

    it("merges a held manual refresh into the list as it is now: edits, a delete and the sync that follows", async () => {
      await openInbox([row("mail-1", { $seen: true }), row("mail-2", { $seen: true })]);
      const page = deferred<unknown>();
      const sync = deferred<ReturnType<typeof synced>>();
      mockJmapClient.getMailboxMessages.mockReturnValueOnce(page.promise);
      mockReadMailSync.mockReturnValueOnce(sync.promise);

      const loads = mockJmapClient.getMailboxMessages.mock.calls.length;
      await refresh();
      await waitForExpectation(() =>
        expect(mockJmapClient.getMailboxMessages).toHaveBeenCalledTimes(loads + 1),
      );

      await press("Toggle star mail-1");
      serverKeywords["mail-1"] = { $seen: true, $flagged: true };
      await press("Mark unread mail-1");
      serverKeywords["mail-1"] = { $flagged: true };
      await waitForExpectation(() => {
        expect(mockJmapClient.toggleFlagged).toHaveBeenCalledTimes(1);
        expect(mockJmapClient.bulkMarkAsUnread).toHaveBeenCalledTimes(1);
      });
      await press("Trash mail-2");
      expect(listRow("mail-2")).toBeNull();
      // The page read before the trash is not used, so the refresh asks once more.
      mockJmapClient.getMailboxMessages.mockResolvedValue({ messages: [row("mail-1", { $seen: true })], total: 1 });

      await act(async () => {
        page.resolve({
          messages: [row("mail-1", { $seen: true }), row("mail-2", { $seen: true })],
          total: 2,
        });
      });
      expect(isStarred()).toBe(true);
      expect(isUnread()).toBe(true);
      expect(listRow("mail-2")).toBeNull();

      await act(async () => {
        sync.resolve(synced([row("mail-1", { $seen: true })]));
      });
      await waitForExpectation(() =>
        expect(confirmingReads().length).toBeGreaterThan(0),
      );
      expect(isStarred()).toBe(true);
      expect(isUnread()).toBe(true);
    });

    it.each([false, true])(
      "closes the open message when a sync removes its row and keeps it open otherwise (strict mode %s)",
      async (strict) => {
        await openInbox([row("mail-1"), row("mail-2")], strict);
        await act(async () => {
          Array.from(container.querySelectorAll("button"))
            .find((button) => button.textContent === "Encrypted hello")
            ?.click();
        });
        await waitForExpectation(() => expect(readerOpen()).toBe(true));

        await deliverSync([], ["mail-2"]);
        await waitForExpectation(() => expect(listRow("mail-2")).toBeNull());
        expect(readerOpen()).toBe(true);

        await deliverSync([], ["mail-1"]);
        await waitForExpectation(() => {
          expect(listRow("mail-1")).toBeNull();
          expect(readerOpen()).toBe(false);
        });
      },
      15_000,
    );

    it("drops a held manual refresh when another mailbox is open by the time it answers", async () => {
      await openInbox([row("mail-1")]);
      const page = deferred<unknown>();
      mockJmapClient.getMailboxMessages.mockImplementation(
        async (...args: unknown[]) =>
          args[1] === "junk-1"
            ? {
                messages: [
                  {
                    ...row("mail-9"),
                    subject: "Junk hello",
                    mailboxIds: { "junk-1": true },
                  },
                ],
                total: 1,
              }
            : page.promise,
      );

      const loads = mockJmapClient.getMailboxMessages.mock.calls.length;
      await refresh();
      await waitForExpectation(() =>
        expect(mockJmapClient.getMailboxMessages).toHaveBeenCalledTimes(loads + 1),
      );
      await act(async () => {
        Array.from(container.querySelectorAll("button"))
          .find((element) => element.textContent?.includes("Junk Mail"))
          ?.click();
      });
      await waitForExpectation(() => expect(listRow("mail-9")).not.toBeNull());

      await act(async () => {
        page.resolve({ messages: [row("mail-1")], total: 1 });
      });
      expect(listRow("mail-9")).not.toBeNull();
      expect(listRow("mail-1")).toBeNull();
    });
  });
});

it("shares an attachment download only for that session and retries failures", async () => {
  const load = createAttachmentBlobLoader();
  const attachment = { blobId: "blob", name: "test.txt" };
  const downloadBlob = jest.fn(async () => new Blob(["hello"], { type: "image/svg+xml" }));
  const mailbox = {
    session: { apiUrl: "http://localhost/jmap", accounts: {}, primaryAccounts: {} },
    client: { downloadBlob },
  };
  downloadBlob.mockRejectedValueOnce(new Error("offline"));
  await expect(load(attachment, mailbox)).rejects.toThrow("offline");
  const hover = load(attachment, mailbox);
  expect(load(attachment, mailbox)).toBe(hover);
  expect((await hover).blob.type).toBe("application/octet-stream");
  await load(attachment, mailbox);
  expect(downloadBlob).toHaveBeenCalledTimes(2);
  await load(attachment, { ...mailbox, session: { ...mailbox.session } });
  expect(downloadBlob).toHaveBeenCalledTimes(3);
});
