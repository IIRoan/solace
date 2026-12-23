/** @jest-environment jsdom */

import React, { act } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

jest.mock("lucide-react", () => ({
  XIcon: () => null,
}));

import {
  ConfirmationDialogContent,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("DialogContent", () => {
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
  });

  it("positions spotlight dialogs in the upper viewport", () => {
    act(() => {
      root.render(
        <Dialog open>
          <DialogContent
            variant="spotlight"
            showClose={false}
            aria-describedby={undefined}
          >
            <DialogTitle className="sr-only">Command Palette</DialogTitle>
            palette
          </DialogContent>
        </Dialog>,
      );
    });

    const content = document.querySelector<HTMLElement>(
      "[data-slot='dialog-content'][data-variant='spotlight']",
    );

    expect(content).not.toBeNull();
    expect(content?.className).toContain("left-1/2");
    expect(content?.className).toContain("top-[10%]");
    expect(content?.className).toContain("-translate-x-1/2");
    // Spotlight does NOT vertically center — keeps the command palette near
    // the top of the viewport. Guard against accidental re-centering.
    expect(content?.className).not.toContain("-translate-y-1/2");
  });

  it("keeps centered dialogs centered in the viewport", () => {
    act(() => {
      root.render(
        <Dialog open>
          <DialogContent
            variant="center"
            showClose={false}
            aria-describedby={undefined}
          >
            <DialogTitle className="sr-only">Settings</DialogTitle>
            content
          </DialogContent>
        </Dialog>,
      );
    });

    const content = document.querySelector<HTMLElement>(
      "[data-slot='dialog-content'][data-variant='center']",
    );

    expect(content).not.toBeNull();
    expect(content?.className).toContain("left-1/2");
    expect(content?.className).toContain("top-1/2");
    expect(content?.className).toContain("-translate-x-1/2");
    expect(content?.className).toContain("-translate-y-1/2");
    expect(content?.className).toContain("dialog-center-animation");
  });

  it("insets header and footer slots from the content edge by default", () => {
    act(() => {
      root.render(
        <Dialog open>
          <DialogContent showClose={false} aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>Delete event?</DialogTitle>
            </DialogHeader>
            <DialogFooter>
              <button type="button">Delete</button>
            </DialogFooter>
          </DialogContent>
        </Dialog>,
      );
    });

    const header = document.querySelector("[data-slot='dialog-header']");
    const footer = document.querySelector("[data-slot='dialog-footer']");

    expect(header?.className.split(" ")).toEqual(
      expect.arrayContaining(["px-5", "pt-5", "pb-3"]),
    );
    expect(footer?.className.split(" ")).toEqual(
      expect.arrayContaining(["px-5", "py-4", "border-t"]),
    );
  });

  it("keeps confirmation details inset with the heading and actions outside the scrolling region", () => {
    act(() => {
      root.render(
        <Dialog open>
          <ConfirmationDialogContent
            title="Save public key?"
            description="Check the fingerprint."
            details={<code>1234 ABCD</code>}
          >
            <button type="button">Cancel</button>
          </ConfirmationDialogContent>
        </Dialog>,
      );
    });

    const body = document.querySelector("[data-slot='dialog-body']");
    const footer = document.querySelector("[data-slot='dialog-footer']");
    expect(body?.getAttribute("tabindex")).toBe("0");
    expect(body?.getAttribute("aria-label")).toBe("Confirmation details");
    expect(body?.className.split(" ")).toEqual(
      expect.arrayContaining([
        "p-5",
        "min-h-0",
        "overflow-y-auto",
        "wrap-anywhere",
      ]),
    );
    expect(body?.querySelector("h2")?.textContent).toBe("Save public key?");
    expect(body?.querySelector("code")?.textContent).toBe("1234 ABCD");
    expect(body?.nextElementSibling).toBe(footer);
    expect(footer?.querySelector("button")?.textContent).toBe("Cancel");
  });

  it("draws no empty action bar when the details bring their own actions", () => {
    act(() => {
      root.render(
        <Dialog open>
          <ConfirmationDialogContent
            title="Save a recovery kit"
            description="Enter your password."
            details={<button type="button">Create</button>}
          />
        </Dialog>,
      );
    });

    expect(document.querySelector("[data-slot='dialog-footer']")).toBeNull();
    expect(
      document.querySelector("[data-slot='dialog-body']")?.className,
    ).toContain("max-sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))]");
  });

  it("uses the dedicated spotlight animation instead of generic transform classes", () => {
    act(() => {
      root.render(
        <Dialog open>
          <DialogContent
            variant="spotlight"
            showClose={false}
            aria-describedby={undefined}
          >
            <DialogTitle className="sr-only">Command Palette</DialogTitle>
            palette
          </DialogContent>
        </Dialog>,
      );
    });

    const content = document.querySelector<HTMLElement>(
      "[data-slot='dialog-content'][data-variant='spotlight']",
    );

    expect(content).not.toBeNull();
    expect(content?.className).toContain("dialog-spotlight-animation");
    expect(content?.className).not.toContain("animate-in");
    expect(content?.className).not.toContain("slide-in-from-top-4");
    expect(content?.className).not.toContain("zoom-in-95");
  });
});

/**
 * Source-level guard. Tailwind v4 emits the centering offset on the native
 * `translate` CSS property; if the dialog keyframes ever animate `transform`
 * or `translate` again they will compose with that and visibly knock the
 * dialog off-center. This catches that regression without needing a real
 * browser.
 */
describe("dialog centered animation keyframes", () => {
  const stylesheets = [
    join(__dirname, "../../styles/globals.css"),
    join(__dirname, "../../../../../apps/web/app/globals.css"),
  ];

  const extractKeyframeBlock = (css: string, name: string) => {
    const pattern = new RegExp(
      `@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n  \\}`,
      "m",
    );
    const match = css.match(pattern);
    return match ? match[1] : null;
  };

  for (const stylesheet of stylesheets) {
    describe(stylesheet, () => {
      const css = readFileSync(stylesheet, "utf8");

      it("never references removed broken keyframes", () => {
        for (const removedKeyframe of [
          "spotlightSlideDown",
          "spotlightSlideUp",
          "spotlightCenterEnter",
          "spotlightCenterExit",
          "centerEnter",
          "centerExit",
        ]) {
          expect(css).not.toContain(`@keyframes ${removedKeyframe}`);
        }
      });

      it("keeps spotlight opening and closing at a fixed size", () => {
        for (const name of ["dialogSpotlightEnter", "dialogSpotlightExit"]) {
          const block = extractKeyframeBlock(css, name);
          expect(block).not.toBeNull();
          expect(block).toMatch(/\bopacity\s*:/);
          expect(block).not.toMatch(
            /\b(?:scale|transform|translate|width|height)\s*:/,
          );
        }
        expect(css).toMatch(
          /\.dialog-spotlight-animation\s*\{[^}]*animation:\s*dialogSpotlightEnter/,
        );
        expect(css).toMatch(
          /\.dialog-spotlight-animation\[data-state="closed"\]\s*\{[^}]*animation:\s*dialogSpotlightExit/,
        );
      });

      for (const keyframeName of [
        "dialogCenteredEnter",
        "dialogCenteredExit",
      ]) {
        it(`${keyframeName} only animates opacity and scale (never transform/translate)`, () => {
          const block = extractKeyframeBlock(css, keyframeName);
          expect(block).not.toBeNull();
          expect(block).not.toMatch(/\btransform\s*:/);
          expect(block).not.toMatch(/\btranslate\s*:/);
          expect(block).toMatch(/\bscale\s*:/);
          expect(block).toMatch(/\bopacity\s*:/);
        });
      }
    });
  }
});
