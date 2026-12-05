/** @jest-environment jsdom */

import { runInNewContext } from "node:vm";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { nativeMailDarkTheme, nativeMailLightTheme } from "@workspace/design-tokens";
import { HtmlEmailView } from "./HtmlEmailView";

type MockWebViewProps = {
  source: { html: string };
  injectedJavaScript: string;
  originWhitelist: string[];
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onLoad: () => void;
  onLoadStart: () => void;
  onError: () => void;
  onContentProcessDidTerminate: () => void;
  onRenderProcessGone: () => void;
  onShouldStartLoadWithRequest: (request: { url: string }) => boolean;
};

let mockWebViewHtml: string | null = null;
let mockWebViewProps: MockWebViewProps | null = null;

jest.mock("react-native", () => ({
  ActivityIndicator: () => <div role="progressbar" />,
  Platform: { OS: "ios" },
  StyleSheet: {
    create: (styles: object) => styles,
    absoluteFill: {},
  },
  Text: ({ children }: { children?: ReactNode }) => children,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => <div data-testid={testID}>{children}</div>,
}));

jest.mock("react-native-webview", () => ({
  WebView: (props: MockWebViewProps) => {
    mockWebViewHtml = props.source.html;
    mockWebViewProps = props;
    return null;
  },
}));


const REMOTE_IMAGE_URL = "https://cdn.example.com/banner.png";
const EMAIL_HTML = `<p>Hello</p><img src="${REMOTE_IMAGE_URL}" width="600" height="200" alt="Banner">`;
const LIGHT_READER_PROPS = { isDark: false, appIsDark: false, theme: nativeMailLightTheme };

describe("HtmlEmailView", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  const onLinkPress = jest.fn();

  beforeEach(() => {
    onLinkPress.mockReset();
    mockWebViewHtml = null;
    mockWebViewProps = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("reports readiness only after the current message's native document loads", () => {
    const renderMessage = (id: string) => act(() => root.render(
      <HtmlEmailView key={id} html={`<p>${id}</p>`} {...LIGHT_READER_PROPS} onLinkPress={onLinkPress} />,
    ));
    const currentWebView = () => {
      if (!mockWebViewProps) throw new Error("WebView not rendered");
      return mockWebViewProps;
    };
    const ready = () => container.querySelector('[data-testid="mail-html-body-ready"]');

    renderMessage("opening");
    const opening = currentWebView();
    expect(ready()).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() => opening.onLoad());
    expect(ready()).not.toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();

    renderMessage("reply");
    expect(currentWebView().source.html).toContain("reply");
    expect(ready()).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() => opening.onLoad());
    expect(ready()).toBeNull();
    act(() => currentWebView().onMessage({ nativeEvent: { data: "h:240" } }));
    expect(ready()).toBeNull();
    act(() => currentWebView().onLoad());
    expect(ready()).not.toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("resets readiness for a changed document and never completes on load errors", () => {
    const renderDocument = (html: string) => act(() => root.render(
      <HtmlEmailView html={html} {...LIGHT_READER_PROPS} onLinkPress={onLinkPress} />,
    ));
    const currentWebView = () => {
      if (!mockWebViewProps) throw new Error("WebView not rendered");
      return mockWebViewProps;
    };
    const ready = () => container.querySelector('[data-testid="mail-html-body-ready"]');

    renderDocument("<p>First document</p>");
    const first = currentWebView();
    act(() => first.onLoad());
    expect(ready()).not.toBeNull();
    renderDocument("<p>Changed document</p>");
    expect(ready()).toBeNull();
    act(() => first.onLoad());
    expect(ready()).toBeNull();

    for (const event of ["onLoadStart", "onError", "onContentProcessDidTerminate", "onRenderProcessGone"] as const) {
      act(() => currentWebView()[event]());
      expect(ready()).toBeNull();
      act(() => currentWebView().onLoad());
      expect(ready()).not.toBeNull();
    }
  });

  it("blocks remote images when the caller does not opt in", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          html={EMAIL_HTML}
          isDark={false}
          appIsDark={false}
          theme={nativeMailLightTheme}
          onLinkPress={onLinkPress}
        />,
      ),
    );

    expect(mockWebViewHtml).toContain("Hello");
    expect(mockWebViewHtml).not.toContain(REMOTE_IMAGE_URL);
    expect(mockWebViewHtml).not.toMatch(/img-src[^;"]*https:/);
  });

  it("loads remote images only when explicitly allowed", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          html={EMAIL_HTML}
          isDark={false}
          appIsDark={false}
          theme={nativeMailLightTheme}
          blockRemoteImages={false}
          onLinkPress={onLinkPress}
        />,
      ),
    );

    expect(mockWebViewHtml).toContain(REMOTE_IMAGE_URL);
    expect(mockWebViewHtml).toMatch(/img-src[^;"]*https:/);
  });

  it("lays the mail on the sheet's own colour, and one kept light on a light canvas of the dark page", () => {
    const render = (isDark: boolean) =>
      act(() =>
        root.render(
          <HtmlEmailView html={EMAIL_HTML} isDark={isDark} appIsDark theme={nativeMailDarkTheme} onLinkPress={onLinkPress} />,
        ),
      );

    render(false);
    expect(mockWebViewHtml).toContain(`background:${nativeMailDarkTheme.colors.foreground}`);
    render(true);
    expect(mockWebViewHtml).toContain(`background:${nativeMailDarkTheme.colors.card}`);
  });

  it("fits wide mail after Android lays out the WebView and restores it when it fits", () => {
    act(() => root.render(
      <HtmlEmailView html={EMAIL_HTML} isDark={false} appIsDark={false} theme={nativeMailLightTheme} onLinkPress={onLinkPress} />,
    ));
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const document = window.document.implementation.createHTMLDocument();
    Object.defineProperty(document, "readyState", { value: "complete" });
    Object.defineProperty(document.body, "scrollWidth", { value: 600 });
    const viewport = Object.assign(new EventTarget(), { innerWidth: 0 });
    runInNewContext(mockWebViewProps.injectedJavaScript, { window: viewport, document, setTimeout: jest.fn() });
    expect(document.body.style.transform).toBe("");

    viewport.innerWidth = 300;
    viewport.dispatchEvent(new Event("resize"));
    expect(document.body.style.transform).toBe("scale(0.5)");

    viewport.innerWidth = 600;
    viewport.dispatchEvent(new Event("resize"));
    expect(document.body.style.transform).toBe("");
    expect(document.body.style.width).toBe("");
  });

  it("hands tapped links to the host and ignores malformed messages", () => {
    act(() =>
      root.render(
        <HtmlEmailView html={EMAIL_HTML} isDark={false} appIsDark={false} theme={nativeMailLightTheme} onLinkPress={onLinkPress} />,
      ),
    );
    const props = mockWebViewProps;
    if (!props) throw new Error("WebView not rendered");

    expect(props.injectedJavaScript).toContain("'link:'");
    expect(props.originWhitelist).toEqual(expect.arrayContaining(["mailto:*", "tel:*"]));
    props.onMessage({ nativeEvent: { data: 'link:{"href":"mailto:a@example.org","text":"Write"}' } });
    props.onMessage({ nativeEvent: { data: "link:{not json" } });
    props.onMessage({ nativeEvent: { data: 'link:{"href":"https://x.test","text":"x","extra":1}' } });
    expect(onLinkPress.mock.calls).toEqual([[{ href: "mailto:a@example.org", text: "Write" }]]);

    expect(props.onShouldStartLoadWithRequest({ url: "tel:+31201234567" })).toBe(false);
    expect(props.onShouldStartLoadWithRequest({ url: "data:text/html,x" })).toBe(false);
    expect(props.onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(true);
    expect(onLinkPress).toHaveBeenLastCalledWith({ href: "tel:+31201234567", text: "" });
    expect(onLinkPress).toHaveBeenCalledTimes(2);
  });
});
