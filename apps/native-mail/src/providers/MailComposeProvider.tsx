import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ComposeSheet } from "@/components/mail/ComposeSheet";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import { areInterruptedSendsClaimed, claimInterruptedSends } from "@/lib/mail/interrupted-sends";
import { findOutgoingDraft, settleReopenedMessage } from "@/lib/mail/outgoing-messages";
import { captureSessionDataScope, isSessionDataScopeCurrent } from "@workspace/native-core/lib/session-data-lifecycle";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { WorkspaceThemeScope } from "@workspace/native-core/providers/ThemeProvider";

interface MailComposeContextValue {
  openCompose: (request?: ComposeRequest) => void;
}

const MailComposeContext = createContext<MailComposeContextValue | null>(null);

/** Hosts the compose drawer above the mail list and message screens. */
export function MailComposeProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  const [visible, setVisible] = useState(false);
  const [request, setRequest] = useState<ComposeRequest | null>(null);
  const [presentKey, setPresentKey] = useState(0);
  // Messages coming back from an undone or failed send never replace the one being written.
  const [waiting, setWaiting] = useState<ComposeRequest[]>([]);
  const { toast } = useToast();
  // Updated with the state, not in an effect: the sheet can report close-complete in the same commit as a reopen.
  const visibleRef = useRef(visible);
  // A toast or question from an earlier render may still call in after sign-out.
  const signedInRef = useRef(isAuthenticated);
  const [wasAuthenticated, setWasAuthenticated] = useState(isAuthenticated);

  // Unmount the session on sign-out so the draft's recipients and decrypted body leave memory.
  if (wasAuthenticated !== isAuthenticated) {
    setWasAuthenticated(isAuthenticated);
    if (!isAuthenticated) {
      setVisible(false);
      setRequest(null);
      setWaiting([]);
    }
  }

  // A layout effect, so a screen that opens a draft in its first effect already finds the session.
  useLayoutEffect(() => {
    signedInRef.current = isAuthenticated;
    if (!isAuthenticated) visibleRef.current = false;
  }, [isAuthenticated]);

  const openCompose = (asked: ComposeRequest = {}) => {
    if (!signedInRef.current) return;
    if (asked.mode === "draft" && !areInterruptedSendsClaimed()) {
      // An earlier launch may have been sending this draft, so it opens once that is known, a moment after the app started.
      const session = captureSessionDataScope();
      const openOnceClaimed = async () => {
        const claimed = await claimInterruptedSends();
        // Another message was opened meanwhile, and a draft never replaces it.
        if (!isSessionDataScopeCurrent(session) || visibleRef.current) return;
        if (claimed) openCompose(asked);
        else toast("Solace can't open drafts yet. Try again in a moment.", "error");
      };
      openOnceClaimed().catch(() => undefined);
      return;
    }
    const outgoing = asked.mode === "draft" && asked.messageId ? findOutgoingDraft(asked.messageId) : undefined;
    if (outgoing && !outgoing.request) {
      toast(outgoing.sent ? "This message was already sent. Its draft is being removed." : "This message is still being sent.", "info");
      return;
    }
    const next = outgoing?.request ?? asked;
    if (next.restore && visibleRef.current) {
      setWaiting((queue) => [...queue, next]);
      toast("Your message opens when you close this one.", "info");
      return;
    }
    settleReopenedMessage(next);
    visibleRef.current = true;
    setWaiting((queue) => queue.filter((entry) => entry !== next));
    setRequest(next);
    setVisible(true);
    setPresentKey((key) => key + 1);
  };

  const closeCompose = () => {
    visibleRef.current = false;
    setVisible(false);
  };

  const handleCloseComplete = () => {
    if (visibleRef.current) return;
    setRequest(null);
    const [next] = waiting;
    if (next) openCompose(next);
  };

  const contextValue = { openCompose };

  return (
    <MailComposeContext.Provider value={contextValue}>
      {children}
      <WorkspaceThemeScope>
        <ComposeSheet
          visible={visible}
          request={request}
          presentKey={presentKey}
          onClose={closeCompose}
          onCloseComplete={handleCloseComplete}
          onRestore={openCompose}
        />
      </WorkspaceThemeScope>
    </MailComposeContext.Provider>
  );
}

export function useMailCompose(): MailComposeContextValue {
  const ctx = useContext(MailComposeContext);
  if (!ctx) {
    throw new Error("useMailCompose must be used within a MailComposeProvider");
  }
  return ctx;
}
