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
import { MessageList } from "@/components/mail/message-list";
import type { JmapEmailMessage } from "@/lib/mail/types";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({
    count,
    getItemKey,
  }: {
    count: number;
    getItemKey?: (index: number) => string;
  }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 68,
        size: 68,
        key: getItemKey?.(index) ?? String(index),
      })),
    getTotalSize: () => count * 68,
    scrollToIndex: jest.fn(),
    measure: jest.fn(),
    measureElement: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/lib/utils", () => ({
  cn: (...args: Array<string | false | null | undefined>) =>
    args.filter(Boolean).join(" "),
}));

jest.mock("@workspace/ui/components/ui/context-menu", () => {
  const Passthrough = ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  );

  return {
    ContextMenu: Passthrough,
    ContextMenuContent: Passthrough,
    ContextMenuItem: ({
      children,
      onClick,
    }: {
      children: React.ReactNode;
      onClick?: () => void;
    }) => <button onClick={onClick}>{children}</button>,
    ContextMenuPortal: Passthrough,
    ContextMenuSeparator: () => <hr />,
    ContextMenuSub: Passthrough,
    ContextMenuSubContent: Passthrough,
    ContextMenuSubTrigger: ({ children }: { children: React.ReactNode }) => (
      <button>{children}</button>
    ),
    ContextMenuTrigger: ({
      children,
      asChild,
    }: {
      children: React.ReactElement;
      asChild?: boolean;
    }) => (asChild ? children : <button>{children}</button>),
  };
});

jest.mock("@workspace/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({
    children,
    asChild,
  }: {
    children: React.ReactElement;
    asChild?: boolean;
  }) => (asChild ? children : <button>{children}</button>),
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock("@workspace/ui/components/ui", () => ({
  AppLoadingState: () => <div>Loading...</div>,
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button>,
}));

jest.mock("@/components/mail/mail-avatar", () => ({
  SenderAvatar: () => <div data-testid="sender-avatar" />,
}));

jest.mock("lucide-react", () => {
  const Icon = (props: React.SVGProps<SVGSVGElement>) => <svg {...props} />;
  const named: Record<string, typeof Icon> = {
    Trash2: Icon,
    FolderInput: Icon,
    Mail: Icon,
    MailOpen: Icon,
    MailCheck: Icon,
    CheckSquare: Icon,
    Square: Icon,
    Flag: Icon,
    MoreHorizontal: Icon,
    Search: Icon,
    Star: Icon,
    Paperclip: Icon,
    MessageSquare: Icon,
  };
  return new Proxy(named, {
    get: (target, prop) =>
      typeof prop === "string" ? (target[prop] ?? Icon) : Icon,
  });
});

describe("MessageList", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    class MockResizeObserver {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    globalThis.ResizeObserver =
      MockResizeObserver as typeof ResizeObserver;

    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: jest.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });
  });

  const message: JmapEmailMessage = {
    id: "message-1",
    threadId: "thread-1",
    subject: "Hello",
    from: [{ email: "ada@example.com", name: "Ada" }],
    receivedAt: "2026-05-20T10:00:00.000Z",
    keywords: {},
  };

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
  });

  it("resumes pagination after search even when the row count stays the same", () => {
    jest.useFakeTimers();
    try {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      const renderedRoot = root;
      const render = (onLoadMore?: () => void) => act(() => renderedRoot.render(
        <MessageList
          messages={[message]}
          selectedMessageId={null}
          timeFormat="24h"
          onSelect={jest.fn()}
          hasMore={Boolean(onLoadMore)}
          onLoadMore={onLoadMore}
        />,
      ));
      const first = jest.fn();
      const latest = jest.fn();
      render();
      render(first);
      render(latest);
      act(() => { jest.advanceTimersByTime(200); });
      expect(first).not.toHaveBeenCalled();
      expect(latest).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("asks for a page that failed again only once the user scrolls", () => {
    // Like a real one, it reports the size as soon as it starts.
    globalThis.ResizeObserver = class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe() { this.report([], this); }
      disconnect() {}
      unobserve() {}
    };
    jest.useFakeTimers();
    try {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      const renderedRoot = root;
      const onLoadMore = jest.fn();
      const render = (state: { isLoadingMore?: boolean; loadMoreFailed?: boolean }) => act(() => {
        renderedRoot.render(
          <MessageList messages={[message]} selectedMessageId={null} timeFormat="24h" onSelect={jest.fn()} hasMore onLoadMore={onLoadMore} {...state} />,
        );
      });
      const wait = () => act(() => { jest.advanceTimersByTime(1_000); });
      render({});
      wait();
      expect(onLoadMore).toHaveBeenCalledTimes(1);
      render({ isLoadingMore: true });
      render({ loadMoreFailed: true });
      wait();
      expect(onLoadMore).toHaveBeenCalledTimes(1);
      container.querySelector("[data-mail-list-scroll]")?.dispatchEvent(new Event("scroll"));
      wait();
      expect(onLoadMore).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("reads no page while a file search looks or waits, and offers older mail", () => {
    // Like a real one, it reports the size as soon as it starts.
    globalThis.ResizeObserver = class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe() { this.report([], this); }
      disconnect() {}
      unobserve() {}
    };
    jest.useFakeTimers();
    try {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      const renderedRoot = root;
      const onLoadMore = jest.fn();
      const searchOlder = jest.fn();
      const render = (state: { isReading: boolean; isPaused: boolean }) => act(() => {
        renderedRoot.render(
          <MessageList messages={[]} selectedMessageId={null} timeFormat="24h" onSelect={jest.fn()} hasMore onLoadMore={onLoadMore} fileSearch={{ listed: 100, searchOlder, ...state }} />,
        );
      });
      const wait = () => act(() => { jest.advanceTimersByTime(1_000); });
      render({ isReading: true, isPaused: false });
      wait();
      render({ isReading: false, isPaused: true });
      wait();
      expect(onLoadMore).not.toHaveBeenCalled();
      expect(container.textContent).toContain("newest 100 messages");
      act(() => container?.querySelector("button")?.click());
      expect(searchOlder).toHaveBeenCalledTimes(1);
      render({ isReading: false, isPaused: false });
      wait();
      expect(onLoadMore).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("avoids nested buttons while keeping row and selection controls interactive", () => {
    const onSelect = jest.fn();

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[message]}
          selectedMessageId={null}
          timeFormat="24h"
          onSelect={onSelect}
        />,
      );
    });

    expect(renderedContainer.querySelector("button button")).toBeNull();

    const selectButton = renderedContainer.querySelector(
      'button[aria-label="Select message"]',
    );
    expect(selectButton).not.toBeNull();

    act(() => {
      selectButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(onSelect).not.toHaveBeenCalled();
    expect(renderedContainer.textContent).toContain("1 selected");
    expect(selectButton?.getAttribute("aria-pressed")).toBe("true");

    expect(renderedContainer.querySelector('[role="button"]')).toBeNull();
    const row = renderedContainer.querySelector<HTMLButtonElement>(
      'button[aria-label^="Ada, Hello, "]',
    );
    expect(row).not.toBeNull();

    act(() => {
      row?.click();
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("message-1");
  });

  it("marks a row with its labels, named for screen readers", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedRoot = root;
    const labels = [
      { id: "a", name: "Testlabel", color: "green" },
      { id: "b", name: "test123", color: "#f83" },
      { id: "c", name: "Other", color: "blue" },
    ];
    const tagged = { ...message, keywords: { "label:a": true, "label:b": true, "label:c": true } };

    act(() => renderedRoot.render(
      <MessageList messages={[tagged]} labels={labels} selectedMessageId={null} timeFormat="24h" onSelect={jest.fn()} />,
    ));

    expect(Array.from(container.querySelectorAll("[title]"), (dot) => dot.getAttribute("title"))).toEqual([
      "Testlabel", "test123", "Other",
    ]);
    expect(container.querySelector('button[aria-label*="Testlabel, test123, Other"]')).not.toBeNull();
  });

  it("names unread and open rows without relying on color", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const unread: JmapEmailMessage = { ...message, id: "message-2", threadId: "thread-2", subject: "Draft" };
    const read: JmapEmailMessage = { ...message, keywords: { $seen: true } };

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[read, unread]}
          selectedMessageId="message-1"
          timeFormat="24h"
          onSelect={jest.fn()}
        />,
      );
    });

    const openRow = renderedContainer.querySelector('button[aria-label^="Ada, Hello, "]');
    const unreadRow = renderedContainer.querySelector('button[aria-label^="Ada, Draft, "]');
    expect(openRow?.getAttribute("aria-current")).toBe("true");
    expect(openRow?.getAttribute("aria-label")).not.toContain("Unread");
    expect(unreadRow?.hasAttribute("aria-current")).toBe(false);
    expect(unreadRow?.getAttribute("aria-label")).toMatch(/, Unread$/);
  });

  it("shows only the subject for an encrypted message", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const encrypted: JmapEmailMessage = {
      ...message,
      preview: "-----BEGIN PGP MESSAGE-----\n\nciphertext\n-----END PGP MESSAGE-----",
    };

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[encrypted]}
          selectedMessageId={null}
          timeFormat="24h"
          onSelect={jest.fn()}
        />,
      );
    });

    expect(renderedContainer.textContent).toContain("Hello");
    expect(renderedContainer.textContent).not.toContain("Encrypted message");
    expect(renderedContainer.textContent).not.toContain("–");
  });

  it("shows a paperclip on encrypted mail only when it is known to hold a file", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedRoot = root;
    const encrypted: JmapEmailMessage = { ...message, hasAttachment: true, "header:Content-Type:asText": " multipart/encrypted; boundary=x" };
    const label = (decryptedFiles?: ReadonlyMap<string, boolean>) => {
      act(() => {
        renderedRoot.render(
          <MessageList messages={[encrypted]} decryptedFiles={decryptedFiles} selectedMessageId={null} timeFormat="24h" onSelect={jest.fn()} />,
        );
      });
      return document.body.querySelector("button[aria-label*='Hello']")?.getAttribute("aria-label");
    };
    expect(label()).not.toContain("Has attachment");
    expect(label(new Map([[message.id, true]]))).toContain("Has attachment");
  });

  it("drops selected messages that a filter hides", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const other: JmapEmailMessage = { ...message, id: "message-2", threadId: "thread-2" };
    const render = (messages: JmapEmailMessage[]) =>
      act(() => {
        renderedRoot.render(
          <MessageList
            messages={messages}
            selectedMessageId={null}
            timeFormat="24h"
            onSelect={jest.fn()}
          />,
        );
      });

    render([message, other]);
    act(() => {
      renderedContainer
        .querySelector('button[aria-label="Select message"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(renderedContainer.textContent).toContain("1 selected");

    render([other]);
    expect(renderedContainer.textContent).not.toContain("1 selected");
  });

  it("opens the row's actions on right click without opening the message", () => {
    const onSelect = jest.fn();
    const onDelete = jest.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[message]}
          selectedMessageId={null}
          timeFormat="24h"
          onSelect={onSelect}
          onDelete={onDelete}
        />,
      );
    });
    act(() => {
      renderedContainer
        .querySelector('button[aria-label^="Ada, Hello, "]')
        ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });

    const deleteItem = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.includes("Delete") || item.textContent?.includes("Trash"));
    act(() => deleteItem?.click());
    expect(onDelete).toHaveBeenCalledWith("message-1");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows the bar only for checked conversations, not for the open one", () => {
    const onBulkDelete = jest.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const other: JmapEmailMessage = { ...message, id: "message-2", threadId: "thread-2", subject: "Plans" };

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[message, other]}
          selectedMessageId="message-1"
          timeFormat="24h"
          onSelect={jest.fn()}
          onBulkDelete={onBulkDelete}
        />,
      );
    });

    expect(renderedContainer.querySelector('[aria-label="Delete"]')).toBeNull();
    act(() => renderedContainer.querySelectorAll<HTMLButtonElement>('button[aria-label="Select message"]')[1]?.click());
    expect(renderedContainer.textContent).toContain("1 selected");
    act(() => renderedContainer.querySelector<HTMLElement>('[aria-label="Delete"]')?.click());
    expect(onBulkDelete).toHaveBeenCalledWith(["message-2"]);
  });

  it("puts conversations under day headings that select their day while selecting", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const now = Date.now();
    const today: JmapEmailMessage = { ...message, id: "today", threadId: "t-today", receivedAt: new Date(now).toISOString() };
    const older: JmapEmailMessage = { ...message, id: "older", threadId: "t-older", receivedAt: "2020-03-04T10:00:00.000Z" };
    const sameDay: JmapEmailMessage = { ...message, id: "older-2", threadId: "t-older-2", receivedAt: "2020-03-04T09:00:00.000Z" };

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[today, older, sameDay]}
          selectedMessageId={null}
          timeFormat="24h"
          timezone="Europe/Amsterdam"
          onSelect={jest.fn()}
        />,
      );
    });

    expect(Array.from(renderedContainer.querySelectorAll("h2")).map((heading) => heading.textContent)).toEqual([
      "Today",
      "March 2020",
    ]);
    const selectButtons = renderedContainer.querySelectorAll<HTMLButtonElement>('button[aria-label="Select message"]');
    act(() => selectButtons[0]?.click());
    expect(renderedContainer.textContent).toContain("1 selected");

    const selectDay = Array.from(renderedContainer.querySelectorAll("button")).find((button) =>
      button.textContent?.startsWith("Select all from March 2020"),
    );
    act(() => selectDay?.click());
    expect(renderedContainer.textContent).toContain("3 selected");
  });

  it("expands a thread held from an earlier visit at once while it refreshes", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const reply: JmapEmailMessage = { ...message, id: "message-2", subject: "Re: Hello", receivedAt: "2026-05-21T10:00:00.000Z" };
    const earlier: JmapEmailMessage = { ...message, id: "message-0", subject: "Earlier note", receivedAt: "2026-05-19T10:00:00.000Z" };
    const onExpandThread = jest.fn((_threadId: string) => new Promise<JmapEmailMessage[]>(() => {}));

    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[message, reply]}
          selectedMessageId={null}
          timeFormat="24h"
          onSelect={jest.fn()}
          onExpandThread={onExpandThread}
          cachedThreadMessages={(threadId) => (threadId === "thread-1" ? [earlier, message, reply] : undefined)}
        />,
      );
    });

    act(() => {
      renderedContainer.querySelector<HTMLButtonElement>('button[aria-label$="thread messages"]')?.click();
    });

    expect(onExpandThread).toHaveBeenCalledWith("thread-1");
    expect(renderedContainer.textContent).toContain("Earlier note");
    expect(renderedContainer.querySelector(".animate-spin")).toBeNull();
  });

  it("archives, marks, stars and deletes from the row without opening it, for the whole conversation", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const mailboxes = [
      { id: "inbox-1", name: "Inbox", role: "inbox" },
      { id: "archive-1", name: "Archive", role: "archive" },
      { id: "trash-1", name: "Trash", role: "trash" },
    ];
    const handlers = {
      onSelect: jest.fn(),
      onArchive: jest.fn(),
      onMarkAsRead: jest.fn(),
      onMarkAsUnread: jest.fn(),
      onToggleFlagged: jest.fn(),
      onDelete: jest.fn(),
      onBulkDelete: jest.fn(),
    };
    const lone: JmapEmailMessage = { ...message, id: "message-9", threadId: "thread-9", subject: "Alone" };
    const reply: JmapEmailMessage = { ...message, id: "message-2", subject: "Re: Hello", receivedAt: "2026-05-21T10:00:00.000Z" };
    const render = (currentMailboxId: string) =>
      act(() => {
        renderedRoot.render(
          <MessageList
            messages={[lone, message, reply]}
            mailboxes={mailboxes}
            currentMailboxId={currentMailboxId}
            selectedMessageId={null}
            timeFormat="24h"
            {...handlers}
          />,
        );
      });
    const rowControl = (subject: string, label: string) => {
      const rowElement = renderedContainer.querySelector(`button[aria-label*="${subject}"]`)?.parentElement;
      return rowElement?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;
    };

    render("inbox-1");
    act(() => rowControl("Alone", "Archive")?.click());
    act(() => rowControl("Alone", "Mark as read")?.click());
    act(() => rowControl("Alone", "Star")?.click());
    act(() => rowControl("Alone", "Delete")?.click());
    act(() => rowControl("Re: Hello", "Archive")?.click());
    act(() => rowControl("Re: Hello", "Delete")?.click());

    expect(handlers.onArchive).toHaveBeenCalledWith(["message-9"]);
    expect(handlers.onMarkAsRead).toHaveBeenCalledWith("message-9");
    expect(handlers.onToggleFlagged).toHaveBeenCalledWith("message-9");
    expect(handlers.onDelete).toHaveBeenCalledWith("message-9");
    expect(handlers.onArchive).toHaveBeenCalledWith(["message-1", "message-2"]);
    expect(handlers.onBulkDelete).toHaveBeenCalledWith(["message-1", "message-2"]);
    expect(handlers.onSelect).not.toHaveBeenCalled();

    render("archive-1");
    expect(rowControl("Alone", "Archive")).toBeNull();
    expect(rowControl("Alone", "Delete")).not.toBeNull();

    render("trash-1");
    expect(rowControl("Alone", "Archive")).toBeNull();
    expect(rowControl("Alone", "Delete")).toBeNull();
  });

  it("offers Archive in the right-click menu and the selection bar before the account has an Archive folder", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const renderedContainer = container;
    const renderedRoot = root;
    const onArchive = jest.fn();
    act(() => {
      renderedRoot.render(
        <MessageList
          messages={[message]}
          mailboxes={[{ id: "inbox-1", name: "Inbox", role: "inbox" }]}
          currentMailboxId="inbox-1"
          selectedMessageId={null}
          timeFormat="24h"
          onSelect={jest.fn()}
          onArchive={onArchive}
        />,
      );
    });
    const row = renderedContainer.querySelector('button[aria-label^="Ada, Hello, "]')?.parentElement;

    act(() => {
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    });
    const menuArchive = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent === "Archive",
    );
    act(() => menuArchive?.click());
    expect(onArchive).toHaveBeenCalledWith(["message-1"]);

    act(() => {
      renderedContainer.querySelector<HTMLButtonElement>('button[aria-label="Select message"]')?.click();
    });
    const barArchive = Array.from(renderedContainer.querySelectorAll<HTMLButtonElement>('button[aria-label="Archive"]')).find(
      (button) => !row?.contains(button),
    );
    act(() => barArchive?.click());
    expect(onArchive).toHaveBeenCalledTimes(2);
    expect(onArchive).toHaveBeenLastCalledWith(["message-1"]);
  });
});
