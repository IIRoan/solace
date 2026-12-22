import React, {
  createContext,
  useContext,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

export interface MailSelectionContextValue {
  /** The id of the mailbox currently being viewed, or null before init. */
  selectedMailboxId: string | null;
  /** Update the selected mailbox. */
  setSelectedMailboxId: (id: string | null) => void;
  /** Message ids in list order when the reader was opened from a row, for auto-advance. */
  readerOrder: string[];
  setReaderOrder: Dispatch<SetStateAction<string[]>>;
}

const MailSelectionContext = createContext<MailSelectionContextValue | null>(
  null,
);

export function MailSelectionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [selectedMailboxId, setSelectedMailboxId] = useState<string | null>(
    null,
  );

  const [readerOrder, setReaderOrder] = useState<string[]>([]);

  const value: MailSelectionContextValue = {
    selectedMailboxId,
    setSelectedMailboxId,
    readerOrder,
    setReaderOrder,
  };

  return (
    <MailSelectionContext.Provider value={value}>
      {children}
    </MailSelectionContext.Provider>
  );
}

export function useMailSelection(): MailSelectionContextValue {
  const ctx = useContext(MailSelectionContext);
  if (!ctx) {
    throw new Error(
      "useMailSelection must be used within a MailSelectionProvider",
    );
  }
  return ctx;
}
