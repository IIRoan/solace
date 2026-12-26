/** @jest-environment jsdom */

import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { useMailReaderBody } from "./use-mail-reader-body";

jest.mock("react-native", () => ({ useColorScheme: () => "light" }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock("./use-mail-settings", () => ({ useMailDisplaySettings: () => ({ settings: { emailAppearance: "auto" } }) }));

it("draws mail for the theme picked in Solace, not for the phone's", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let isDark: boolean | undefined;
  function Harness() {
    const body = useMailReaderBody(
      "m1",
      { htmlContent: null, plainContent: "Hello" } as Parameters<typeof useMailReaderBody>[1], // Only what the body reads.
      {} as Parameters<typeof useMailReaderBody>[2], // No reminder or invitation.
      { flipped: false, analysis: null, onAnalysis: () => undefined },
    );
    useEffect(() => { isDark = body.isDark; });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
  expect(isDark).toBe(true);
  await act(async () => root.unmount());
});
