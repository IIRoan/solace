import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ComposeSheet } from "@/components/mail/ComposeSheet";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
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
  // Updated with the state, not in an effect: the sheet can report close-complete in the same commit as a reopen.
  const visibleRef = useRef(visible);
  const [wasAuthenticated, setWasAuthenticated] = useState(isAuthenticated);

  // Unmount the session on sign-out so the draft's recipients and decrypted body leave memory.
  if (wasAuthenticated !== isAuthenticated) {
    setWasAuthenticated(isAuthenticated);
    if (!isAuthenticated) {
      setVisible(false);
      setRequest(null);
    }
  }

  const openCompose = (next: ComposeRequest = {}) => {
    visibleRef.current = true;
    setRequest(next);
    setVisible(true);
    setPresentKey((key) => key + 1);
  };

  const closeCompose = () => {
    visibleRef.current = false;
    setVisible(false);
  };

  const handleCloseComplete = () => {
    if (!visibleRef.current) {
      setRequest(null);
    }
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
