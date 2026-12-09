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

jest.mock("lucide-react", () => {
  const Icon = () => null;
  return {
    RotateCcw: Icon,
    Check: Icon,
    X: Icon,
    ArrowLeft: Icon,
    FileText: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    AlertTriangle: Icon,
    Trash2: Icon,
    Lock: Icon,
    Loader2: Icon,
    ImageIcon: Icon,
    Pencil: Icon,
    Plus: Icon,
    Upload: Icon,
    HelpCircle: Icon,
    Shield: Icon,
    Users: Icon,
  };
});

jest.mock("@workspace/ui/components/ui/identity-avatar", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    IdentityAvatar: ({
      email,
      src,
      onImageLoadedChange,
    }: {
      email?: string;
      src?: string | null;
      onImageLoadedChange?: (loaded: boolean) => void;
    }) => {
      useEffect(() => {
        onImageLoadedChange?.(Boolean(src) && !src?.includes("broken"));
      }, [onImageLoadedChange, src]);
      return <div data-testid="identity-avatar">{email}</div>;
    },
  };
});

import { AccountSettings } from "../../components/command-palette/account-settings";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  );

  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("AccountSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders account info and delete-account confirmation flow", async () => {
    const handleDeleteAccount = jest.fn();
    const handleChangePassword = jest.fn<NonNullable<React.ComponentProps<typeof AccountSettings>["handleChangePassword"]>>(
      async () => undefined,
    );

    await act(async () => {
      root.render(
        <AccountSettings
          goBack={() => {}}
          saving={false}
          handleReset={() => {}}
          deletingAccount={false}
          handleDeleteAccount={handleDeleteAccount}
          accountName="Avery"
          accountEmail="avery@example.com"
          accountImage={null}
          sessionLoading={false}
          changingPassword={false}
          handleChangePassword={handleChangePassword}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Avery");
    expect(container.textContent).toContain("avery@example.com");
    expect(container.textContent).toContain("Change Password");

    const openDeleteButton = Array.from(
      container.querySelectorAll("button"),
    ).find((el) => el.textContent?.includes("Delete Account"));
    expect(openDeleteButton).toBeDefined();

    await act(async () => {
      openDeleteButton?.click();
      await Promise.resolve();
    });

    const confirmDeleteButton = Array.from(
      container.querySelectorAll("button"),
    ).find((el) => el.textContent?.includes("Delete my account"));
    expect(confirmDeleteButton).toBeDefined();
    expect(confirmDeleteButton?.disabled).toBe(false);
    expect(document.activeElement?.textContent).toBe("Cancel");

    const emailInput = Array.from(container.querySelectorAll("label"))
      .find((label) => label.textContent === "Type your email to confirm")
      ?.control as HTMLInputElement | null | undefined;
    expect(emailInput?.getAttribute("autocomplete")).toBe("off");

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "someone@example.com");
      confirmDeleteButton?.click();
      await Promise.resolve();
    });

    expect(handleDeleteAccount).not.toHaveBeenCalled();
    expect(emailInput?.getAttribute("aria-invalid")).toBe("true");
    const errorId = emailInput?.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId ?? "")?.textContent).toBe(
      "That doesn’t match. Type avery@example.com to delete your account.",
    );
    expect(document.activeElement).toBe(emailInput);

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "  AVERY@Example.com ");
      await Promise.resolve();
    });
    expect(emailInput?.hasAttribute("aria-invalid")).toBe(false);

    await act(async () => {
      confirmDeleteButton?.click();
      await Promise.resolve();
    });

    expect(handleDeleteAccount).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an uploaded picture", "/api/profiles/avatars/abcdefghijklmnopqrstuv", true],
    ["a picture that fails to load", "https://broken.example.com/a.png", false],
  ])("offers Remove only for %s", async (_label, accountImage, canRemove) => {
    await act(async () => {
      root.render(
        <AccountSettings
          goBack={() => {}}
          saving={false}
          handleReset={() => {}}
          deletingAccount={false}
          handleDeleteAccount={() => {}}
          accountName="Avery"
          accountEmail="avery@example.com"
          accountImage={accountImage}
          sessionLoading={false}
          changingPassword={false}
          handleChangePassword={async () => {}}
          handleUpdateProfile={async () => {}}
        />,
      );
      await Promise.resolve();
    });

    const avatarButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label$="profile picture"]',
    );
    expect(avatarButton?.getAttribute("aria-label")).toBe(
      canRemove ? "Change profile picture" : "Add profile picture",
    );
    if (canRemove) {
      await act(async () => {
        avatarButton?.click();
        await Promise.resolve();
      });
    }

    const buttonTexts = Array.from(container.querySelectorAll("button")).map(
      (button) => button.textContent,
    );
    expect(buttonTexts.includes("Remove")).toBe(canRemove);
  });

  it("shows loading skeleton while session is loading", async () => {
    await act(async () => {
      root.render(
        <AccountSettings
          goBack={() => {}}
          saving={false}
          handleReset={() => {}}
          deletingAccount={false}
          handleDeleteAccount={() => {}}
          accountName={null}
          accountEmail={null}
          sessionLoading={true}
          changingPassword={false}
          handleChangePassword={async () => {}}
        />,
      );
      await Promise.resolve();
    });

    // Should not show "Email unavailable" while loading
    expect(container.textContent).not.toContain("Email unavailable");
  });

  it("renders the clarified change-password helper copy", async () => {
    await act(async () => {
      root.render(
        <AccountSettings
          goBack={() => {}}
          saving={false}
          handleReset={() => {}}
          deletingAccount={false}
          handleDeleteAccount={() => {}}
          accountName="Avery"
          accountEmail="avery@example.com"
          sessionLoading={false}
          changingPassword={false}
          handleChangePassword={async () => {}}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      "Update your sign-in password. It also unlocks your encrypted data.",
    );
  });

  it("shows the clarified success message after a password change", async () => {
    const handleChangePassword = jest.fn<NonNullable<React.ComponentProps<typeof AccountSettings>["handleChangePassword"]>>(
      async () => undefined,
    );

    await act(async () => {
      root.render(
        <AccountSettings
          goBack={() => {}}
          saving={false}
          handleReset={() => {}}
          deletingAccount={false}
          handleDeleteAccount={() => {}}
          accountName="Avery"
          accountEmail="avery@example.com"
          sessionLoading={false}
          changingPassword={false}
          handleChangePassword={handleChangePassword}
        />,
      );
      await Promise.resolve();
    });

    const openPasswordButton = Array.from(
      container.querySelectorAll("button"),
    ).find((element) => element.textContent?.includes("Change Password"));

    await act(async () => {
      openPasswordButton?.click();
      await Promise.resolve();
    });

    const inputs = Array.from(container.querySelectorAll("input"));
    expect(inputs).toHaveLength(3);

    await act(async () => {
      setInputValue(inputs[0] as HTMLInputElement, "old-password");
      setInputValue(inputs[1] as HTMLInputElement, "new-password");
      setInputValue(inputs[2] as HTMLInputElement, "new-password");
      await Promise.resolve();
    });

    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Update Password"),
    );

    await act(async () => {
      submitButton?.click();
      await Promise.resolve();
    });

    expect(handleChangePassword).toHaveBeenCalledWith({
      currentPassword: "old-password",
      newPassword: "new-password",
    });
    expect(container.textContent).toContain(
      "Your password has been updated. It also unlocks your encrypted data when you sign in.",
    );
  });

  it("offers no password action to an account without an email password", async () => {
    await act(async () => {
      root.render(
        <AccountSettings
          goBack={() => {}}
          saving={false}
          handleReset={() => {}}
          deletingAccount={false}
          handleDeleteAccount={() => {}}
          accountName="Avery"
          accountEmail="avery@example.com"
          sessionLoading={false}
          hasPasswordAccount={false}
          changingPassword={false}
          handleChangePassword={async () => {}}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain("Set Email Password");
    expect(container.textContent).not.toContain("Change Password");
    expect(container.textContent).not.toContain("separate encryption password");
  });
});
