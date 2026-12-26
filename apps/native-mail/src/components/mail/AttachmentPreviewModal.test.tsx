/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { nativeMailLightTheme } from "@workspace/design-tokens";
import { AttachmentPreviewModal } from "./AttachmentPreviewModal";

const mockFile = new TextEncoder().encode("€".repeat(300_000));
const mockReadBytes = jest.fn(async (length: number) => mockFile.slice(0, length));
const mockClose = jest.fn();

jest.mock("react-native", () => {
  const Box = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return {
    Image: () => null,
    Modal: Box,
    Pressable: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
      <div data-pressable role={accessibilityRole}>{children}</div>
    ),
    ScrollView: Box,
    StyleSheet: { create: (styles: unknown) => styles },
    Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
    View: Box,
    useWindowDimensions: () => ({ height: 800 }),
  };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/components/ui/loading", () => ({ CenteredLoader: () => null }));
jest.mock("./optional-webview", () => ({ WebView: null }));
jest.mock("@/lib/mail/attachment-cache", () => ({ releaseCachedAttachment: jest.fn(async () => undefined) }));
jest.mock("expo-file-system", () => ({
  File: class {
    open = () => ({ readBytes: mockReadBytes, close: mockClose });
  },
}));

it("reads only the start of a long text file, and says there is more", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const loadCached = async () => ({ uri: "file:///log.txt", mimeType: "text/plain", fileName: "log.txt" });
  await act(async () => root.render(
    <AttachmentPreviewModal visible name="log.txt" kind="text" theme={nativeMailLightTheme} loadCached={loadCached} onClose={jest.fn()} onShare={jest.fn()} />,
  ));
  expect(container.textContent).toContain("€\n\n[This preview ends here.");
  expect(container.textContent?.match(/€/g)).toHaveLength(200_000);
  expect(mockReadBytes.mock.calls[0]?.[0]).toBeLessThan(mockFile.length);
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(container.querySelectorAll("[data-pressable]:not([role=button])")).toHaveLength(0);
  await act(async () => root.unmount());
});
