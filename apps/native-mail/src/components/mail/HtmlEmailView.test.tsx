/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { nativeMailDarkTheme, nativeMailLightTheme } from "@workspace/design-tokens";
import type { MailReaderAnalysis, MailReaderRenderPayload } from "@workspace/mail-reader/protocol";
import { HtmlEmailView } from "./HtmlEmailView";

type MockWebViewProps = {
  ref?: React.Ref<{ injectJavaScript: (script: string) => void }>;
  source: { html: string };
  injectedJavaScript: string;
  style: { backgroundColor?: string }[];
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onLoad?: () => void;
  onError: () => void;
  onShouldStartLoadWithRequest: (request: { url: string; isTopFrame?: boolean }) => boolean;
};

let mockProps: MockWebViewProps | null = null;
let mockScripts: string[] = [];
let mockMounts = 0;

jest.mock("@workspace/mail-reader/webview-script", () => ({ MAIL_READER_WEBVIEW_SCRIPT: "/* reader */" }));

jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: { create: (styles: object) => styles, absoluteFill: {} },
  Text: ({ children }: { children?: ReactNode }) => children,
  View: ({ children, testID, style }: { children?: ReactNode; testID?: string; style?: { height?: number }[] }) => (
    <div data-testid={testID} data-height={style?.[0]?.height}>
      {children}
    </div>
  ),
}));

jest.mock("react-native-webview", () => ({
  WebView: (props: MockWebViewProps) => {
    const { useImperativeHandle, useLayoutEffect } = jest.requireActual<typeof import("react")>("react");
    useImperativeHandle(props.ref, () => ({ injectJavaScript: (script: string) => mockScripts.push(script) }));
    useLayoutEffect(() => {
      mockMounts += 1;
    }, []);
    mockProps = props;
    return null;
  },
}));

const ANALYSIS: MailReaderAnalysis = {
  hasRemoteContent: true,
  trackers: { count: 1, hosts: ["t.example"] },
  hasQuote: true,
  designed: false,
  renderedDark: false,
};

function webView(): MockWebViewProps {
  if (!mockProps) throw new Error("WebView not rendered");
  return mockProps;
}

function bootPage(): string {
  return /boot\("([^"]+)"\)/.exec(webView().injectedJavaScript)?.[1] ?? "";
}

function post(message: object) {
  act(() => webView().onMessage({ nativeEvent: { data: JSON.stringify(message) } }));
}

function renders(): MailReaderRenderPayload[] {
  return mockScripts.flatMap((script) => {
    const json = /\.render\(([\s\S]*)\);true;$/.exec(script)?.[1];
    return json ? [JSON.parse(json) as MailReaderRenderPayload] : [];
  });
}

function lastPage(): string {
  return renders().at(-1)?.page ?? "";
}

describe("HtmlEmailView", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onLinkPress = jest.fn();
  const onAnalysis = jest.fn();

  const render = (props: Partial<React.ComponentProps<typeof HtmlEmailView>> = {}) =>
    act(() =>
      root.render(
        <HtmlEmailView
          messageId="m1"
          html="<p>Hello</p>"
          appIsDark={false}
          emailAppearance="auto"
          flipped={false}
          quotesShown={false}
          theme={nativeMailLightTheme}
          onLinkPress={onLinkPress}
          onAnalysis={onAnalysis}
          loader={<div role="progressbar" />}
          {...props}
        />,
      ),
    );
  const boot = () => post({ page: bootPage(), type: "boot" });
  const testId = () => container.querySelector("[data-testid^='mail-html-body']")?.getAttribute("data-testid");

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    onLinkPress.mockReset();
    onAnalysis.mockReset();
    mockProps = null;
    mockScripts = [];
    mockMounts = 0;
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(() => act(() => root.unmount()));

  it("loads the shared reader into a shell that runs no page script", () => {
    render();
    expect(webView().source.html).toContain("script-src 'none'");
    expect(webView().source.html).toContain('sandbox="allow-same-origin"');
    expect(webView().source.html).not.toContain("allow-scripts");
    expect(webView().injectedJavaScript).toContain("/* reader */");
  });

  it("renders the mail once the shell boots, with remote images and trackers blocked by default", () => {
    render();
    expect(renders()).toEqual([]);
    expect(testId()).toBe("mail-html-body-booting");
    boot();
    expect(renders()).toHaveLength(1);
    expect(renders()[0]?.input).toMatchObject({ html: "<p>Hello</p>", blockRemoteImages: true, blockTrackingPixels: true, emailAppearance: "auto" });
    expect(testId()).toBe("mail-html-body-loading");
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();

    post({ page: lastPage(), type: "ready" });
    expect(testId()).toBe("mail-html-body-ready");
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("sends a new document when the images policy changes and ignores the old one's messages", () => {
    render();
    boot();
    const first = lastPage();
    render({ blockRemoteImages: false });
    expect(renders().at(-1)?.input.blockRemoteImages).toBe(false);
    expect(lastPage()).not.toBe(first);

    post({ page: first, type: "ready" });
    post({ page: first, type: "link", href: "https://example.com/", text: "old" });
    expect(testId()).toBe("mail-html-body-loading");
    expect(onLinkPress).not.toHaveBeenCalled();
    expect(mockMounts).toBe(1);
  });

  it("toggles quotes inside the loaded frame without sending the mail again", () => {
    render();
    boot();
    const sent = renders().length;
    render({ quotesShown: true });
    expect(renders()).toHaveLength(sent);
    expect(mockScripts.at(-1)).toBe(`window.__solaceMailReader&&window.__solaceMailReader.setQuotesShown(${JSON.stringify(lastPage())},true);true;`);
  });

  it("follows the reported height, hands links to the host and drops malformed messages", () => {
    render();
    boot();
    post({ page: lastPage(), type: "height", height: 812 });
    expect(container.querySelector("[data-height]")?.getAttribute("data-height")).toBe("812");

    post({ page: lastPage(), type: "link", href: "https://example.com/a", text: "Site" });
    expect(onLinkPress).toHaveBeenCalledWith({ href: "https://example.com/a", text: "Site" });
    act(() => webView().onMessage({ nativeEvent: { data: `${lastPage()}:link:{"href":"https://evil.test"}` } }));
    post({ page: lastPage(), type: "link", href: "https://evil.test", text: "x", extra: true });
    expect(onLinkPress).toHaveBeenCalledTimes(1);
  });

  it("reports the analysis and gives a mail kept light its own canvas in the dark theme", () => {
    render({ appIsDark: true, theme: nativeMailDarkTheme });
    boot();
    expect(webView().style.at(-1)?.backgroundColor).toBe(nativeMailDarkTheme.colors.card);
    expect(renders()[0]?.lightFrame?.canvas).toBe(nativeMailDarkTheme.colors.foreground);

    post({ page: lastPage(), type: "analysis", analysis: ANALYSIS });
    expect(onAnalysis).toHaveBeenCalledWith(ANALYSIS);
    expect(webView().style.at(-1)?.backgroundColor).toBe(nativeMailDarkTheme.colors.foreground);
  });

  it("restores the current mail after the shell reloads and refuses every navigation but the frame's own", () => {
    render();
    boot();
    const sent = renders().length;
    act(() => webView().onLoad?.());
    expect(renders()).toHaveLength(sent + 1);
    expect(renders().at(-1)?.page).toBe(renders()[sent - 1]?.page);

    expect(webView().onShouldStartLoadWithRequest({ url: "about:srcdoc", isTopFrame: false })).toBe(true);
    expect(webView().onShouldStartLoadWithRequest({ url: "about:srcdoc", isTopFrame: true })).toBe(false);
    expect(webView().onShouldStartLoadWithRequest({ url: "https://example.com/" })).toBe(false);
  });
});
