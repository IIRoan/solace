/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import {
  AttachmentPreviewDialog,
  PdfAttachmentThumbnail,
} from "../../components/mail/attachment-preview-dialog";

const mockGetDocument = jest.fn();

jest.mock("lucide-react", () => ({
  FileText: () => null,
  Loader2: () => null,
  Minus: () => null,
  Plus: () => null,
  XIcon: () => null,
}));

jest.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: (...args: unknown[]) => mockGetDocument(...args),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const originalGetContext = HTMLCanvasElement.prototype.getContext;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ setTransform: jest.fn() }),
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: originalGetContext,
  });
  jest.clearAllMocks();
});

it("renders only nearby PDF pages and cancels pages leaving the viewport", async () => {
  const original = globalThis.IntersectionObserver;
  const cancel = jest.fn();
  const render = jest.fn(() => ({ promise: Promise.resolve(), cancel }));
  let show = (_page: Element, _visible: boolean) => {};
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: class {
      constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
        show = (target, isIntersecting) => callback([{ target, isIntersecting }]);
      }
      observe() {}
      disconnect() {}
    },
  });
  mockGetDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 40,
      getPage: async () => ({ getViewport: () => ({ width: 400, height: 600 }), render }),
    }),
    destroy: async () => undefined,
  });
  try {
    await act(async () => root.render(
      <AttachmentPreviewDialog
        preview={{ kind: "pdf", name: "report.pdf", type: "application/pdf", url: "blob:pdf" }}
        onOpenChange={jest.fn()}
      />,
    ));
    const pages = document.querySelectorAll("[data-pdf-page]");
    expect(pages).toHaveLength(40);
    expect(render).toHaveBeenCalledTimes(1);
    await act(async () => {
      show(pages.item(0), false);
      show(pages.item(39), true);
    });
    expect(cancel).toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("Page 40");
  } finally {
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: original });
  }
});

it("renders a PDF.js 6 thumbnail and destroys its loading task", async () => {
  const render = jest.fn(() => ({
    promise: Promise.resolve(),
    cancel: jest.fn(),
  }));
  const destroy = jest.fn(async () => undefined);
  mockGetDocument.mockReturnValue({
    promise: Promise.resolve({
      getPage: async () => ({
        getViewport: () => ({ width: 28, height: 40 }),
        render,
      }),
    }),
    destroy,
  });

  await act(async () => root.render(<PdfAttachmentThumbnail url="blob:pdf" />));

  expect(render).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(container.textContent).not.toContain("PDF preview unavailable");
  expect(container.querySelector("canvas")?.className).not.toContain(
    "invisible",
  );
});

it("handles rejected loading-task cleanup when a thumbnail unmounts", async () => {
  const destroy = jest.fn(async () => {
    throw new Error("Worker already stopped");
  });
  mockGetDocument.mockReturnValue({
    promise: new Promise(() => undefined),
    destroy,
  });
  await act(async () => root.render(<PdfAttachmentThumbnail url="blob:pdf" />));

  await act(async () => root.render(null));

  expect(destroy).toHaveBeenCalledTimes(1);
});

it("names the dialog after the file and says how to recover when a PDF cannot load", async () => {
  mockGetDocument.mockReturnValue({
    promise: Promise.reject(new Error("Invalid PDF structure")),
    destroy: jest.fn(async () => undefined),
  });

  await act(async () => root.render(
    <AttachmentPreviewDialog
      preview={{ kind: "pdf", name: "report.pdf", type: "application/pdf", url: "blob:pdf" }}
      onOpenChange={jest.fn()}
    />,
  ));

  const dialog = document.querySelector('[role="dialog"]');
  const title = document.getElementById(dialog?.getAttribute("aria-labelledby") ?? "");
  expect(title?.textContent).toBe("report.pdf");
  expect(document.body.textContent).not.toContain("Invalid PDF structure");
  expect(document.body.textContent).toContain("download the file");
});

it("closes the attachment on Escape without triggering the reader shortcut", async () => {
  const readerShortcut = jest.fn();
  const onOpenChange = jest.fn();
  window.addEventListener("keydown", readerShortcut);

  try {
    await act(async () => root.render(
      <AttachmentPreviewDialog
        preview={{ kind: "text", name: "note.txt", type: "text/plain", text: "Note" }}
        onOpenChange={onOpenChange}
      />,
    ));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
      }));
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(readerShortcut).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", readerShortcut);
  }
});
