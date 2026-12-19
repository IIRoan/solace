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

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mockSuggestions = [
  {
    email: "alice@example.com",
    displayName: "Alice",
    lastUsedAt: "2026-06-19T10:00:00.000Z",
    useCount: 2,
    contexts: ["mail"] as const,
  },
  {
    email: "bob@example.com",
    displayName: "Bob",
    lastUsedAt: "2026-06-18T10:00:00.000Z",
    useCount: 1,
    contexts: ["mail"] as const,
  },
];

jest.mock("@/hooks/use-recent-contacts", () => ({
  useRecentContacts: jest.fn(() => ({
    payload: { version: 1 as const, contacts: mockSuggestions },
    suggestions: mockSuggestions,
    isAvailable: true,
    isLoading: false,
    recordUsage: jest.fn(),
    flushPending: jest.fn(),
    reload: jest.fn(),
  })),
}));

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

jest.mock("@/components/mail/mail-avatar", () => ({
  SenderAvatar: ({ email }: { email: string }) => <span>{email}</span>,
}));

jest.mock("@workspace/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverAnchor: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="suggestions">{children}</div>
  ),
}));

jest.mock("@workspace/ui/components/ui/input", () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
}));

jest.mock("@workspace/ui/lib/utils", () => ({
  cn: (...args: string[]) => args.filter(Boolean).join(" "),
}));

import { RecipientSuggestInput } from "@/components/mail/recipient-suggest-input";

let container: HTMLDivElement;
let root: Root;
let onChange: jest.Mock<(value: string) => void>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onChange = jest.fn();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  jest.clearAllMocks();
});

function renderInput(value = "") {
  act(() => {
    root.render(
      <RecipientSuggestInput
        value={value}
        onChange={onChange}
        placeholder="To"
        appearance="compose"
        mode="mail"
      />,
    );
  });
}

function StatefulInput({
  onKeyDown,
}: {
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [value, setValue] = React.useState("");
  return (
    <RecipientSuggestInput
      value={value}
      onChange={setValue}
      onKeyDown={onKeyDown}
      placeholder="To"
      appearance="compose"
      mode="mail"
    />
  );
}

function getInput() {
  return container.querySelector("input") as HTMLInputElement;
}

describe("RecipientSuggestInput", () => {
  it("shows recent contacts on focus before typing", () => {
    renderInput("");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="suggestions"]')).not.toBeNull();
    expect(container.textContent).toContain("Recent contacts");
    expect(container.textContent).toContain("alice@example.com");
  });

  it("shows recent contact suggestions while typing", () => {
    renderInput("al");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="suggestions"]')).not.toBeNull();
    expect(container.textContent).toContain("alice@example.com");
  });

  it("inserts a selected suggestion into the field", () => {
    renderInput("al");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    const option = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("alice@example.com"),
    );

    act(() => {
      option!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledWith(
      expect.stringContaining("alice@example.com"),
    );
  });

  it("selects the highlighted suggestion on Enter", () => {
    renderInput("a");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    act(() => {
      getInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });

    act(() => {
      getInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect(onChange).toHaveBeenCalledWith(
      expect.stringContaining("alice@example.com"),
    );
  });

  it("passes Enter to the field when no suggestion matches the typed address", () => {
    const onKeyDown = jest.fn();
    act(() => {
      root.render(<StatefulInput onKeyDown={onKeyDown} />);
    });

    const input = getInput();
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(input, "new-person@example.org");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect(onKeyDown).toHaveBeenCalledWith(
      expect.objectContaining({ key: "Enter" }),
    );
  });

  it("exposes the APG combobox: a listbox of options and the highlighted one as the active descendant", () => {
    renderInput("");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    act(() => {
      getInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });

    const input = getInput();
    const listbox = document.getElementById(input.getAttribute("aria-controls") ?? "");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(listbox?.getAttribute("role")).toBe("listbox");
    const active = document.getElementById(
      input.getAttribute("aria-activedescendant") ?? "",
    );
    expect(active?.getAttribute("role")).toBe("option");
    expect(active?.getAttribute("aria-selected")).toBe("true");
    expect(active?.textContent).toContain("alice@example.com");
  });

  it("passes the field id and error description through to the input", () => {
    act(() => {
      root.render(
        <RecipientSuggestInput
          id="participants"
          aria-invalid
          aria-describedby="participants-error"
          value=""
          onChange={onChange}
          appearance="field"
          mode="calendar"
        />,
      );
    });

    const input = getInput();
    expect(input.id).toBe("participants");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("participants-error");
  });

  it("appends after existing recipients when a comma-separated list is present", () => {
    renderInput("existing@example.com, al");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    const option = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("alice@example.com"),
    );

    act(() => {
      option!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalledWith(
      expect.stringMatching(/existing@example\.com.*alice@example\.com/),
    );
  });

  it("shows finished addresses as chips, edits the last one on Backspace and removes one from its chip", () => {
    renderInput("Alice <alice@example.com>, bob@example.com, ");

    expect(getInput().value).toBe("");
    expect(container.querySelector('button[aria-label="Remove Alice"]')).not.toBeNull();

    act(() => {
      getInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith("Alice <alice@example.com>, bob@example.com");

    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Remove Alice"]')?.click();
    });
    expect(onChange).toHaveBeenLastCalledWith("bob@example.com, ");
  });

  it("turns a typed address into a chip when the field loses focus", () => {
    renderInput("alice@example.com, carol@example.org");

    act(() => {
      getInput().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    expect(onChange).toHaveBeenLastCalledWith("alice@example.com, carol@example.org, ");
  });
});
