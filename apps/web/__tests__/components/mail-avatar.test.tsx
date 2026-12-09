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

jest.mock("@workspace/ui/components/ui/identity-avatar", () => ({
  IdentityAvatar: ({
    email,
    name,
    src,
    logo,
  }: {
    email?: string;
    name?: string;
    src?: string | null;
    logo?: string | null;
  }) => (
    <div
      data-testid="identity-avatar"
      data-email={email}
      data-name={name}
      data-src={src ?? ""}
      data-logo={logo ?? ""}
    />
  ),
}));

jest.mock("@workspace/calendar-client/use-sender-logo", () => ({
  useSenderLogo: (_api: unknown, domain?: string | null) =>
    domain === "bank.example" ? "data:image/webp;base64,BANK" : null,
}));

jest.mock("@/hooks/use-solace-profile-image", () => ({
  useSolaceProfileImage: (email?: string | null) =>
    email === "alice@acme.com"
      ? "https://api.solace.test/api/profiles/avatars/avatar-alice"
      : null,
}));

import { SenderAvatar } from "../../components/mail/mail-avatar";

let container: HTMLDivElement;
let root: Root;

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
  jest.clearAllMocks();
});

const passedMail = {
  from: [{ email: "noreply@bank.example" }],
  "header:Authentication-Results:asText:all": [
    "mx.solace.test; dmarc=pass header.from=bank.example policy.dmarc=reject",
  ],
};

function render(props: Parameters<typeof SenderAvatar>[0]) {
  act(() => {
    root.render(<SenderAvatar {...props} />);
  });
}

describe("SenderAvatar", () => {
  it("passes the address the mark is drawn from", () => {
    render({ email: "alice@acme.com", name: "Alice Example" });

    const avatar = container.querySelector("[data-testid='identity-avatar']");
    expect(avatar?.getAttribute("data-email")).toBe("alice@acme.com");
    expect(avatar?.getAttribute("data-name")).toBe("Alice Example");
  });

  it("shows a looked-up Solace profile picture when one exists", () => {
    render({ email: "alice@acme.com", name: "Alice Example" });

    const avatar = container.querySelector("[data-testid='identity-avatar']");
    expect(avatar?.getAttribute("data-src")).toBe(
      "https://api.solace.test/api/profiles/avatars/avatar-alice",
    );
  });

  it("shows a logo only for the DMARC-passing sender of that mail", () => {
    render({ email: "noreply@bank.example", message: passedMail });
    const avatar = () => container.querySelector("[data-testid='identity-avatar']");
    expect(avatar()?.getAttribute("data-logo")).toBe("data:image/webp;base64,BANK");

    render({ email: "noreply@bank.example" });
    expect(avatar()?.getAttribute("data-logo")).toBe("");

    render({ email: "ana@other.example", message: passedMail });
    expect(avatar()?.getAttribute("data-logo")).toBe("");
  });
});
