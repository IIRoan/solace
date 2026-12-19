/** @jest-environment jsdom */

import { runInNewContext } from "node:vm";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  nativeMailDarkTheme,
  nativeMailLightTheme,
} from "@workspace/design-tokens";
import { HtmlEmailView } from "./HtmlEmailView";

type MockWebViewProps = {
  ref?: React.Ref<{ injectJavaScript: (script: string) => void }>;
  source: { html: string };
  injectedJavaScript: string;
  originWhitelist: string[];
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onLoad?: () => void;
  onLoadStart?: () => void;
  onError: () => void;
  onContentProcessDidTerminate: () => void;
  onRenderProcessGone: () => void;
  onShouldStartLoadWithRequest: (request: {
    url: string;
    isTopFrame?: boolean;
  }) => boolean;
};

function pageId(props: MockWebViewProps) {
  return (
    (mockDocuments.get(props) ?? props.source.html).match(
      /data-solace-page="([^" ]+)"/,
    )?.[1] ?? "unscoped"
  );
}

function report(props: MockWebViewProps, data: string) {
  props.onMessage({ nativeEvent: { data: `${pageId(props)}:${data}` } });
}

function loaded(props: MockWebViewProps) {
  props.onLoad?.();
  report(props, "ready");
}

let mockAutoBoot = true;
let mockAutoFrameLoad = true;
let mockMailWidth = 300;
let mockMailWindow: EventTarget & { innerWidth: number };
let mockTimers: (() => void)[] = [];
let mockNativeDocument: Document | null = null;
let mockMailDocument: Document | null = null;
function mockLoadShell(html: string) {
  mockMailDocument = new window.DOMParser().parseFromString("", "text/html");
  Object.defineProperty(mockMailDocument, "readyState", { value: "loading" });
  mockMailWindow = Object.assign(new EventTarget(), { innerWidth: mockMailWidth });
  mockNativeDocument = new window.DOMParser().parseFromString(
    html,
    "text/html",
  );
  Object.defineProperty(mockNativeDocument, "readyState", {
    value: "complete",
  });
  const frame = mockNativeDocument.querySelector("iframe");
  if (!frame) throw new Error("Reader sandbox missing");
  let frameSource = "";
  Object.defineProperties(frame, {
    contentDocument: { get: () => mockMailDocument },
    contentWindow: { get: () => mockMailWindow },
    srcdoc: {
      get: () => frameSource,
      set: (html: string) => {
        frameSource = html;
        mockMailDocument = new window.DOMParser().parseFromString(
          html,
          "text/html",
        );
        Object.defineProperty(mockMailDocument, "readyState", {
          value: "complete",
        });
        mockMailWindow = Object.assign(new EventTarget(), { innerWidth: mockMailWidth });
        if (mockAutoFrameLoad) frame.onload?.(new Event("load"));
      },
    },
  });
  return mockNativeDocument;
}
let mockNativeWindow: object;
let mockDocuments = new WeakMap<MockWebViewProps, string>();
function mockApplyScript(script: string, props: MockWebViewProps) {
  if (!mockNativeDocument) throw new Error("Native shell not loaded");
  runInNewContext(script, {
    document: mockNativeDocument,
    DOMParser: window.DOMParser,
    window: mockNativeWindow,
    setTimeout: (callback: () => void) => mockTimers.push(callback),
    clearTimeout: jest.fn(),
  });
  mockWebViewHtml = mockMailDocument?.documentElement.outerHTML ?? null;
  if (mockWebViewHtml) mockDocuments.set(props, mockWebViewHtml);
}
let mockWebViewMounts = 0;
let mockWebViewHtml: string | null = null;
let mockWebViewProps: MockWebViewProps | null = null;

jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  StyleSheet: {
    create: (styles: object) => styles,
    absoluteFill: {},
  },
  Text: ({ children }: { children?: ReactNode }) => children,
  View: ({
    children,
    testID,
    style,
  }: {
    children?: ReactNode;
    testID?: string;
    style?: { height?: number }[];
  }) => (
    <div data-testid={testID} data-height={style?.[0]?.height}>
      {children}
    </div>
  ),
}));

jest.mock("react-native-webview", () => ({
  WebView: (props: MockWebViewProps) => {
    const { useLayoutEffect, useImperativeHandle, useRef } =
      jest.requireActual<typeof import("react")>("react");
    useImperativeHandle(props.ref, () => ({
      injectJavaScript: (script: string) => mockApplyScript(script, props),
    }));
    const initialProps = useRef(props);
    useLayoutEffect(() => {
      const initial = initialProps.current;
      mockWebViewMounts += 1;
      const shell = mockLoadShell(initial.source.html);
      mockNativeWindow = Object.assign(new EventTarget(), {
        innerWidth: 300,
        ReactNativeWebView: {
          postMessage: jest.fn((data: string) => {
            if (data === `${shell.documentElement.getAttribute("data-solace-page")}:ready`)
              initial.onMessage({ nativeEvent: { data } });
          }),
        },
      });
      if (mockAutoBoot) mockApplyScript(initial.injectedJavaScript, initial);
    }, []);
    mockWebViewProps = props;
    mockDocuments.set(
      props,
      mockMailDocument?.documentElement.outerHTML ?? props.source.html,
    );
    return null;
  },
}));

const REMOTE_IMAGE_URL = "https://cdn.example.com/banner.png";
const EMAIL_HTML = `<p>Hello</p><img src="${REMOTE_IMAGE_URL}" width="600" height="200" alt="Banner">`;
const LIGHT_READER_PROPS = {
  messageId: "opening",
  loader: <div role="progressbar" />,
  isDark: false,
  appIsDark: false,
  theme: nativeMailLightTheme,
};

describe("HtmlEmailView", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  const onLinkPress = jest.fn();

  beforeEach(() => {
    onLinkPress.mockReset();
    mockWebViewMounts = 0;
    mockAutoBoot = true;
    mockAutoFrameLoad = true;
    mockMailWidth = 300;
    mockTimers = [];
    mockWebViewHtml = null;
    mockNativeDocument = null;
    mockMailDocument = null;
    mockDocuments = new WeakMap();
    mockWebViewProps = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("loads the mail without waiting for the empty shell's initial iframe", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          html={EMAIL_HTML}
          {...LIGHT_READER_PROPS}
          onLinkPress={onLinkPress}
        />,
      ),
    );
    expect(mockWebViewHtml).toContain("Hello");
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).not.toBeNull();
  });

  it("reports readiness only after the current message's native document loads", () => {
    const renderMessage = (id: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={`<p>${id}</p>`}
            {...LIGHT_READER_PROPS}
            messageId={id}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    const currentWebView = () => {
      if (!mockWebViewProps) throw new Error("WebView not rendered");
      return mockWebViewProps;
    };
    const ready = () =>
      container.querySelector('[data-testid="mail-html-body-ready"]');

    renderMessage("opening");
    const opening = currentWebView();
    expect(ready()).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() => loaded(opening));
    act(() => report(opening, "h:600"));
    expect(ready()).not.toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();

    renderMessage("reply");
    expect(mockWebViewMounts).toBe(1);
    expect(
      container.querySelector("[data-height]")?.getAttribute("data-height"),
    ).toBe("400");
    act(() => report(opening, "h:900"));
    expect(
      container.querySelector("[data-height]")?.getAttribute("data-height"),
    ).toBe("400");
    expect(mockDocuments.get(currentWebView())).toContain("reply");
    expect(ready()).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() => loaded(opening));
    expect(
      opening.onShouldStartLoadWithRequest({
        url: "https://example.com/previous",
      }),
    ).toBe(false);
    expect(onLinkPress).not.toHaveBeenCalled();
    expect(ready()).toBeNull();
    act(() => report(currentWebView(), "h:240"));
    expect(ready()).toBeNull();
    act(() => loaded(currentWebView()));
    expect(ready()).not.toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it.each([false, true])("applies only the latest message when the native shell finishes starting (early listener: %s)", (early) => {
    mockAutoBoot = false;
    const render = (id: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={`<p>${id}</p>`}
            {...LIGHT_READER_PROPS}
            messageId={id}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    render("First pending");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const shell = mockWebViewProps;
    const source = shell.source;
    const boot = source.html.match(/data-solace-page="([^" ]+)"/)?.[1];
    expect(source.html).not.toContain("First pending");
    render("Second pending");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    act(() =>
      (early ? shell : mockWebViewProps)?.onMessage({ nativeEvent: { data: `${boot}:ready` } }),
    );
    expect(mockWebViewProps.source).toBe(source);
    expect(mockWebViewHtml).toContain("Second pending");
    expect(mockWebViewHtml).not.toContain("First pending");
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
  });

  it("restores the current content after the native shell reloads", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          html={EMAIL_HTML}
          {...LIGHT_READER_PROPS}
          onLinkPress={onLinkPress}
        />,
      ),
    );
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
    act(() => mockWebViewProps?.onContentProcessDidTerminate());
    const shell = mockLoadShell(mockWebViewProps.source.html);
    const boot = shell.documentElement.getAttribute("data-solace-page");
    act(() =>
      mockWebViewProps?.onMessage({ nativeEvent: { data: `${boot}:ready` } }),
    );
    expect(mockWebViewHtml).toContain("Hello");
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
  });

  it.each([false, true])("starts the latest message on native load without a boot notification (early listener: %s)", (early) => {
    mockAutoBoot = false;
    const render = (id: string) =>
      act(() => root.render(
        <HtmlEmailView
          {...LIGHT_READER_PROPS}
          messageId={id}
          html={`<p>${id}</p>`}
          onLinkPress={onLinkPress}
        />,
      ));
    render("First pending");
    const shell = mockWebViewProps;
    render("Second pending");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const boot = mockWebViewProps.source.html.match(/data-solace-page="([^" ]+)"/)?.[1];
    if (!boot) throw new Error("Native shell identity missing");
    act(() => (early ? shell : mockWebViewProps)?.onLoad?.());
    expect(mockWebViewHtml).toContain("Second pending");
    expect(mockWebViewHtml).not.toContain("First pending");
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).not.toBeNull();
    const loadedDocument = mockMailDocument;
    act(() => mockWebViewProps?.onMessage({ nativeEvent: { data: `${boot}:ready` } }));
    expect(mockMailDocument === loadedDocument).toBe(true);
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).not.toBeNull();
    expect(mockWebViewMounts).toBe(1);
  });

  it("restores the current message when a restarted native shell misses its boot notification", () => {
    mockAutoBoot = false;
    act(() => root.render(
      <HtmlEmailView
        {...LIGHT_READER_PROPS}
        html={EMAIL_HTML}
        onLinkPress={onLinkPress}
      />,
    ));
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    act(() => mockWebViewProps?.onLoad?.());
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    act(() => mockWebViewProps?.onContentProcessDidTerminate());
    mockLoadShell(mockWebViewProps.source.html);
    expect(mockMailDocument?.body.textContent).not.toContain("Hello");
    act(() => mockWebViewProps?.onLoad?.());
    expect(mockMailDocument?.body.textContent).toContain("Hello");
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).not.toBeNull();
  });

  it("restores the requested message when an initial blank frame load replaces it", () => {
    act(() => root.render(
      <HtmlEmailView
        {...LIGHT_READER_PROPS}
        html={EMAIL_HTML}
        onLinkPress={onLinkPress}
      />,
    ));
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    mockMailDocument = new window.DOMParser().parseFromString("", "text/html");
    act(() => mockWebViewProps?.onLoad?.());
    expect(mockMailDocument?.body.textContent).toContain("Hello");
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(container.querySelector('[data-testid="mail-html-body-ready"]')).not.toBeNull();
  });

  it("ignores a frame load whose document does not match the current message", () => {
    mockAutoFrameLoad = false;
    const render = (id: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={`<p>${id}</p>`}
            {...LIGHT_READER_PROPS}
            messageId={id}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    render("first");
    const first = mockMailDocument;
    const frame = mockNativeDocument?.querySelector("iframe");
    if (!frame) throw new Error("Reader sandbox missing");
    const oldLoad = frame.onload;
    render("second");
    const second = mockMailDocument;
    const bridge = (
      mockNativeWindow as { ReactNativeWebView: { postMessage: jest.Mock } }
    ).ReactNativeWebView.postMessage;
    bridge.mockClear();
    mockMailDocument = first;
    act(() => frame.onload?.(new Event("load")));
    expect(bridge).not.toHaveBeenCalled();
    mockMailDocument = second;
    act(() => oldLoad?.call(frame, new Event("load")));
    expect(bridge).not.toHaveBeenCalled();
    act(() => frame.onload?.(new Event("load")));
    expect(bridge).toHaveBeenCalledWith(
      `${mockWebViewProps && pageId(mockWebViewProps)}:ready`,
    );
  });

  it("loads identical bodies as distinct messages without replacing the native WebView", () => {
    const render = (id: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={EMAIL_HTML}
            {...LIGHT_READER_PROPS}
            messageId={id}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    render("first");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const previous = mockWebViewProps;
    act(() => loaded(previous));
    render("second-->");
    expect(mockWebViewMounts).toBe(1);
    expect(mockWebViewHtml).not.toBe(mockDocuments.get(previous));
    expect(mockWebViewProps?.source).toBe(previous.source);
    expect(previous.source.html).not.toContain("Hello");
    expect(mockWebViewHtml).not.toContain("second-->");
    act(() => loaded(previous));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
  });

  it("ignores a previous document's events delivered to the latest native handler", () => {
    const render = (id: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={EMAIL_HTML}
            {...LIGHT_READER_PROPS}
            messageId={id}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    render("first");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const first = mockWebViewProps;
    render("second");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const current = mockWebViewProps;
    act(() => {
      current.onLoad?.();
      current.onMessage({ nativeEvent: { data: `${pageId(first)}:ready` } });
      current.onMessage({ nativeEvent: { data: `${pageId(first)}:h:900` } });
      current.onMessage({
        nativeEvent: {
          data: `${pageId(first)}:link:{"href":"https://example.com/previous","text":"Previous"}`,
        },
      });
    });
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    expect(
      container.querySelector("[data-height]")?.getAttribute("data-height"),
    ).toBe("400");
    expect(onLinkPress).not.toHaveBeenCalled();
    act(() => report(current, "ready"));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
    render("first");
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const reopened = mockWebViewProps;
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() =>
      reopened.onMessage({ nativeEvent: { data: `${pageId(first)}:ready` } }),
    );
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    act(() => report(reopened, "ready"));
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
    render("second");
    render("first");
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    expect(mockWebViewMounts).toBe(1);
  });

  it("resets readiness for a changed document and never completes on load errors", () => {
    const renderDocument = (html: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={html}
            {...LIGHT_READER_PROPS}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    const currentWebView = () => {
      if (!mockWebViewProps) throw new Error("WebView not rendered");
      return mockWebViewProps;
    };
    const ready = () =>
      container.querySelector('[data-testid="mail-html-body-ready"]');

    renderDocument("<p>First document</p>");
    const first = currentWebView();
    act(() => loaded(first));
    expect(ready()).not.toBeNull();
    renderDocument("<p>Changed document</p>");
    expect(ready()).toBeNull();
    act(() => loaded(first));
    expect(ready()).toBeNull();

    for (const event of [
      "onError",
      "onContentProcessDidTerminate",
      "onRenderProcessGone",
    ] as const) {
      act(() => currentWebView()[event]());
      expect(ready()).toBeNull();
      act(() => loaded(currentWebView()));
      expect(ready()).not.toBeNull();
    }
  });

  it("preserves the viewport and loader across image-policy changes, and reuses the renderer for themes", () => {
    const render = (images: boolean, dark: boolean) =>
      act(() =>
        root.render(
          <HtmlEmailView
            html={EMAIL_HTML}
            {...LIGHT_READER_PROPS}
            isDark={dark}
            blockRemoteImages={!images}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    render(false, false);
    if (!mockWebViewProps) throw new Error("WebView not rendered");
    const previous = mockWebViewProps;
    act(() => loaded(previous));
    act(() => report(previous, "h:240"));
    render(true, false);
    expect(
      container.querySelector("[data-height]")?.getAttribute("data-height"),
    ).toBe("240");
    expect(mockWebViewMounts).toBe(1);
    const current = mockWebViewProps;
    if (!current) throw new Error("WebView not rendered");
    expect(current.source).toBe(previous.source);
    expect(current.source.html).toContain('sandbox="allow-same-origin"');
    expect(current.source.html).not.toContain("allow-scripts");
    expect(mockWebViewHtml).toMatch(/img-src[^;"]*https:/);
    expect(pageId(current)).not.toBe(pageId(previous));
    act(() =>
      current.onMessage({ nativeEvent: { data: `${pageId(previous)}:ready` } }),
    );
    act(() =>
      current.onMessage({
        nativeEvent: {
          data: `${pageId(previous)}:link:{"href":"https://example.com/previous","text":"Previous"}`,
        },
      }),
    );
    expect(onLinkPress).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    act(() => previous.onLoadStart?.());
    expect(
      container.querySelector('[data-testid="mail-html-body-ready"]'),
    ).not.toBeNull();
    render(true, true);
    expect(mockWebViewMounts).toBe(1);
    render(false, true);
    expect(mockWebViewHtml).not.toContain(REMOTE_IMAGE_URL);
    expect(mockWebViewHtml).not.toMatch(/img-src[^;"]*https:/);
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("blocks remote images when the caller does not opt in", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          messageId="message"
          html={EMAIL_HTML}
          isDark={false}
          appIsDark={false}
          theme={nativeMailLightTheme}
          onLinkPress={onLinkPress}
          loader={null}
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
          messageId="message"
          html={EMAIL_HTML}
          isDark={false}
          appIsDark={false}
          theme={nativeMailLightTheme}
          blockRemoteImages={false}
          onLinkPress={onLinkPress}
          loader={null}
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
          <HtmlEmailView
            messageId="message"
            html={EMAIL_HTML}
            isDark={isDark}
            appIsDark
            theme={nativeMailDarkTheme}
            onLinkPress={onLinkPress}
            loader={null}
          />,
        ),
      );

    render(false);
    expect(mockWebViewHtml).toContain(
      `background:${nativeMailDarkTheme.colors.foreground}`,
    );
    render(true);
    expect(mockWebViewHtml).toContain(
      `background:${nativeMailDarkTheme.colors.card}`,
    );
  });

  it("fits wide mail after Android lays out the WebView and restores it when it fits", () => {
    mockMailWidth = 0;
    const render = (id: string) =>
      act(() =>
        root.render(
          <HtmlEmailView
            {...LIGHT_READER_PROPS}
            messageId={id}
            html={EMAIL_HTML}
            onLinkPress={onLinkPress}
          />,
        ),
      );
    render("first");
    if (!mockWebViewProps || !mockMailDocument) throw new Error("Mail not loaded");
    const mailDocument = mockMailDocument;
    Object.defineProperty(mailDocument.body, "scrollWidth", { value: 600 });
    const viewport = mockMailWindow;
    const postMessage = (
      mockNativeWindow as { ReactNativeWebView: { postMessage: jest.Mock } }
    ).ReactNativeWebView.postMessage;
    expect(postMessage).toHaveBeenCalledWith(`${pageId(mockWebViewProps)}:ready`);
    expect(mailDocument.body.style.transform).toBe("");

    viewport.innerWidth = 300;
    viewport.dispatchEvent(new Event("resize"));
    expect(mailDocument.body.style.transform).toBe("scale(0.5)");

    viewport.innerWidth = 600;
    viewport.dispatchEvent(new Event("resize"));
    expect(mailDocument.body.style.transform).toBe("");
    expect(mailDocument.body.style.width).toBe("");

    const oldTimers = mockTimers.slice();
    render("next");
    mailDocument.body.style.width = "123px";
    mailDocument.body.style.transform = "scale(0.75)";
    postMessage.mockClear();
    oldTimers.forEach((run) => run());
    viewport.dispatchEvent(new Event("resize"));
    expect(mailDocument.body.style.width).toBe("123px");
    expect(mailDocument.body.style.transform).toBe("scale(0.75)");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("covers the page with the reader's loader until it has loaded", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          messageId="message"
          html={EMAIL_HTML}
          isDark={false}
          appIsDark={false}
          theme={nativeMailLightTheme}
          onLinkPress={onLinkPress}
          loader="Decrypting on this device"
        />,
      ),
    );
    expect(container.textContent).toBe("Decrypting on this device");
    act(() => mockWebViewProps && loaded(mockWebViewProps));
    expect(container.textContent).toBe("");
  });

  it("hands tapped links to the host and ignores malformed messages", () => {
    act(() =>
      root.render(
        <HtmlEmailView
          messageId="message"
          html={'<a href="mailto:a@example.org">Write</a>'}
          isDark={false}
          appIsDark={false}
          theme={nativeMailLightTheme}
          onLinkPress={onLinkPress}
          loader={null}
        />,
      ),
    );
    const props = mockWebViewProps;
    if (!props) throw new Error("WebView not rendered");

    expect(
      props.onShouldStartLoadWithRequest({
        url: "about:srcdoc",
        isTopFrame: false,
      }),
    ).toBe(true);
    expect(
      props.onShouldStartLoadWithRequest({
        url: "about:srcdoc",
        isTopFrame: true,
      }),
    ).toBe(false);
    expect(props.onShouldStartLoadWithRequest({ url: "about:srcdoc" })).toBe(
      false,
    );
    const link = mockMailDocument?.querySelector("a");
    if (!link) throw new Error("Mail link missing");
    const click = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect((mockNativeWindow as { ReactNativeWebView: { postMessage: jest.Mock } })
      .ReactNativeWebView.postMessage).toHaveBeenCalledWith(
      `${pageId(props)}:link:{"href":"mailto:a@example.org","text":"Write"}`,
    );
    expect(props.originWhitelist).toEqual(
      expect.arrayContaining(["mailto:*", "tel:*"]),
    );
    report(props, 'link:{"href":"mailto:a@example.org","text":"Write"}');
    report(props, "link:{not json");
    report(props, 'link:{"href":"https://x.test","text":"x","extra":1}');
    expect(onLinkPress.mock.calls).toEqual([
      [{ href: "mailto:a@example.org", text: "Write" }],
    ]);

    expect(
      props.onShouldStartLoadWithRequest({ url: "tel:+31201234567" }),
    ).toBe(false);
    expect(
      props.onShouldStartLoadWithRequest({ url: "data:text/html,x" }),
    ).toBe(false);
    expect(props.onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(
      true,
    );
    expect(onLinkPress).toHaveBeenCalledTimes(1);
    report(props, 'link:{"href":"tel:+31201234567","text":""}');
    expect(onLinkPress).toHaveBeenLastCalledWith({
      href: "tel:+31201234567",
      text: "",
    });
    expect(onLinkPress).toHaveBeenCalledTimes(2);
  });
});
