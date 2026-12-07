import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Platform, StyleSheet, Text, View, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import { stripHtmlTags } from "@workspace/calendar-core";
import { z } from "@workspace/calendar-core/zod";
import {
  buildEmailHtmlDocument,
  processEmailHtml,
} from "@workspace/calendar-core/mail-html";

import { READER_BLOCK_PADDING } from "./mail-reader-layout";

type WebViewModule = typeof import("react-native-webview");
type WebViewComponent = WebViewModule["WebView"];
type WebViewMessageEvent =
  import("react-native-webview/lib/WebViewTypes").WebViewMessageEvent;
type ShouldStartLoadRequest =
  import("react-native-webview/lib/WebViewTypes").ShouldStartLoadRequest;

let WebView: WebViewComponent | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  WebView = (require("react-native-webview") as WebViewModule).WebView;
} catch {
  WebView = null;
}

/** Injected after load: hand link taps to the host, scale wide tables to device width, then report the visual height so the host can resize. */
const FIT_AND_REPORT_SCRIPT = `
(function() {
  if (typeof window.__solaceReaderCleanup === 'function') window.__solaceReaderCleanup();
  var active = true;
  var timers = [];
  var page = document.documentElement.getAttribute('data-solace-page');
  window.__solaceReaderCleanup = function() {
    active = false;
    document.removeEventListener('click', click, true);
    window.removeEventListener('resize', run);
    window.removeEventListener('load', bind);
    timers.forEach(clearTimeout);
  };
  function report(message) {
    if (active) window.ReactNativeWebView.postMessage(page + ':' + message);
  }
  function click(e) {
    if (!active) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    e.preventDefault();
    report('link:' + JSON.stringify({ href: a.href, text: (a.textContent || '').slice(0, 512) }));
  }
  document.addEventListener('click', click, true);
  var lastH = 0;
  function run() {
    if (!active) return;
    var dw = window.innerWidth;
    // A newly mounted WebView can run this before Android gives it a width.
    if (dw <= 0) return;
    var style = document.body.style;
    style.width = '';
    style.transform = '';
    document.documentElement.style.overflow = '';
    var bw = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth);
    var scale = 1;
    if (bw > dw + 4) {
      scale = dw / bw;
      style.width = bw + 'px';
      style.transformOrigin = '0 0';
      style.transform = 'scale(' + scale + ')';
      document.documentElement.style.overflow = 'hidden';
    }
    var rawH = Math.max(document.body.scrollHeight, document.documentElement.offsetHeight);
    var h = Math.ceil(rawH * scale);
    if (h > 20 && Math.abs(h - lastH) > 1) {
      lastH = h;
      report('h:' + h);
    }
  }
  function bind() {
    if (!active) return;
    run();
    report('ready');
    window.addEventListener('resize', run);
    var imgs = document.images;
    for (var i = 0; i < imgs.length; i++) {
      if (!imgs[i].complete) imgs[i].addEventListener('load', run);
    }
    timers.push(setTimeout(run, 120), setTimeout(run, 400));
  }
  if (document.readyState === 'complete') { bind(); }
  else { window.addEventListener('load', bind); }
  true;
})();
`;

export type MailLinkPress = (link: { href: string; text: string }) => void;

const linkMessageSchema = z.strictObject({
  href: z.string().max(16_384),
  text: z.string().max(512),
});

function parseLinkMessage(
  message: string,
): { href: string; text: string } | null {
  try {
    const parsed = linkMessageSchema.safeParse(JSON.parse(message));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

interface HtmlEmailViewProps {
  messageId: string;
  html: string;
  isDark: boolean;
  appIsDark: boolean;
  theme: ThemeTokens;
  blockRemoteImages?: boolean;
  blockTrackingPixels?: boolean;
  style?: ViewStyle;
  onLinkPress: MailLinkPress;
  /** Covers the page until it has loaded. */
  loader: ReactNode;
}

export function HtmlEmailView({
  messageId,
  html,
  isDark,
  appIsDark,
  theme,
  blockRemoteImages = true,
  blockTrackingPixels = true,
  style,
  onLinkPress,
  loader,
}: HtmlEmailViewProps) {
  const [selection, setSelection] = useState({ messageId, visit: 0 });
  if (selection.messageId !== messageId) {
    setSelection({ messageId, visit: selection.visit + 1 });
  }
  const [loadedVisit, setLoadedVisit] = useState<number | null>(null);
  const [height, setHeight] = useState({ messageId, value: 400 });
  const webViewHeight = height.messageId === messageId ? height.value : 400;
  const styles = createStyles(theme);

  // The mail lies straight on the sheet; one kept light in the dark theme gets a light canvas of its own.
  const ownCanvas = appIsDark && !isDark;
  const canvasColor = ownCanvas ? theme.colors.foreground : theme.colors.card;

  if (!WebView) {
    return (
      <View style={[styles.fallback, style]}>
        <Text style={styles.fallbackText}>{stripToPlainText(html)}</Text>
      </View>
    );
  }

  const document = buildEmailHtmlDocument({
    processedHtml: processEmailHtml({
      html,
      isDark,
      blockTrackingPixels,
      blockRemoteImages,
      canvasColor,
      flattenFrame: true,
    }),
    isDark,
    blockRemoteImages,
    mobileViewport: true,
    canvasColor,
    padding: `${ownCanvas ? READER_BLOCK_PADDING : 0}px ${READER_BLOCK_PADDING}px`,
  });

  return (
    <HtmlEmailDocument
      key={blockRemoteImages ? "blocked-images" : "allowed-images"}
      messageId={messageId}
      document={document}
      canvasColor={canvasColor}
      theme={theme}
      style={style}
      onLinkPress={onLinkPress}
      loader={loadedVisit === selection.visit ? null : loader}
      onReady={() => setLoadedVisit(selection.visit)}
      height={webViewHeight}
      onHeight={(value) => setHeight({ messageId, value })}
    />
  );
}

function HtmlEmailDocument({
  messageId,
  document,
  canvasColor,
  theme,
  style,
  onLinkPress,
  loader,
  onReady,
  height,
  onHeight,
}: {
  onReady: () => void;
  height: number;
  onHeight: (value: number) => void;
  messageId: string;
  loader: ReactNode;
  document: string;
  canvasColor: string;
  theme: ThemeTokens;
  style?: ViewStyle;
  onLinkPress: MailLinkPress;
}) {
  // Native messages reach the latest callback, so each rendered document needs its own bridge identity.
  const [page, setPage] = useState({ messageId, document, sequence: 0 });
  if (page.messageId !== messageId || page.document !== document) {
    setPage({
      messageId,
      document,
      sequence: page.sequence + 1,
    });
  }
  const rendererId = useId();
  const pageId = `${rendererId}:${page.sequence}`;
  const webView = useRef<import("react-native-webview").WebView<unknown>>(null);
  const [bootCount, setBootCount] = useState(0);
  // The empty shell fixes the CSP for this renderer; user content stays in the current document only.
  const [source] = useState(() => ({
    html: document
      .replace(/<body>[\s\S]*<\/body>/, "<body></body>")
      .replace("<html", `<html data-solace-page="${rendererId}:boot"`),
  }));
  useLayoutEffect(() => {
    if (bootCount === 0) return;
    const html = document.replace(
      "<html",
      `<html data-solace-page="${pageId}"`,
    );
    webView.current?.injectJavaScript(`
      (function() {
        var parsed = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html');
        document.head.querySelector('style').textContent = parsed.head.querySelector('style').textContent;
        document.head.querySelector('meta[name="color-scheme"]').content = parsed.head.querySelector('meta[name="color-scheme"]').content;
        document.documentElement.setAttribute('data-solace-page', parsed.documentElement.getAttribute('data-solace-page'));
        document.body.replaceChildren.apply(document.body, Array.from(parsed.body.childNodes));
      })();
      ${FIT_AND_REPORT_SCRIPT}
    `);
  }, [bootCount, document, pageId]);
  const [loadedPage, setLoadedPage] = useState<string | null>(null);
  const currentPage = useRef<string | null>(pageId);
  useLayoutEffect(() => {
    currentPage.current = pageId;
    return () => {
      currentPage.current = null;
    };
  }, [pageId]);
  const isCurrent = () => currentPage.current === pageId;
  const isLoaded = loadedPage === pageId;
  const pending = () => {
    if (isCurrent()) setLoadedPage(null);
  };
  const loaded = () => {
    if (!isCurrent()) return;
    setLoadedPage(pageId);
    onReady();
  };
  const styles = createStyles(theme);
  if (!WebView) return null;

  const onMessage = (event: WebViewMessageEvent) => {
    if (!isCurrent()) return;
    const data = event.nativeEvent.data;
    if (data === `${rendererId}:boot:ready`) {
      setBootCount((count) => count + 1);
      return;
    }
    const prefix = `${pageId}:`;
    if (!data.startsWith(prefix)) return;
    const msg = data.slice(prefix.length);
    if (msg === "ready") {
      loaded();
    } else if (msg.startsWith("h:")) {
      const h = parseInt(msg.slice(2), 10);
      if (!isNaN(h) && h > 20) onHeight(h);
    } else if (msg.startsWith("link:")) {
      const link = parseLinkMessage(msg.slice(5));
      if (link) onLinkPress(link);
    }
  };

  // Only document-bound bridge messages may open links; native navigation has no document identity.
  const onShouldStartLoadWithRequest = (request: ShouldStartLoadRequest) => {
    return isCurrent() && request.url === "about:blank";
  };

  return (
    <View
      testID={isLoaded ? "mail-html-body-ready" : "mail-html-body-loading"}
      style={[{ height }, style]}
    >
      <WebView
        ref={webView}
        testID="mail-html-body"
        // data: is listed only so it reaches onShouldStartLoadWithRequest and is refused there; mailto/tel so the library never hands them to Linking.
        originWhitelist={[
          "about:blank",
          "data:",
          "http://*",
          "https://*",
          "mailto:*",
          "tel:*",
        ]}
        source={source}
        injectedJavaScript={FIT_AND_REPORT_SCRIPT}
        onMessage={onMessage}
        onError={pending}
        onContentProcessDidTerminate={pending}
        onRenderProcessGone={pending}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        scrollEnabled={false}
        overScrollMode="never"
        bounces={false}
        javaScriptEnabled
        domStorageEnabled={false}
        mixedContentMode="never"
        setSupportMultipleWindows={false}
        // Let the outer MailZoomScrollView own pinch-zoom/pan.
        setBuiltInZoomControls={false}
        setDisplayZoomControls={false}
        scalesPageToFit={false}
        style={[StyleSheet.absoluteFill, { backgroundColor: canvasColor }]}
        {...(Platform.OS === "ios"
          ? {
              // Avoid WKWebView competing for the pinch recognizer.
              allowsLinkPreview: false,
            }
          : {})}
      />
      {!isLoaded && loader && (
        <View style={[StyleSheet.absoluteFill, styles.loader]}>{loader}</View>
      )}
    </View>
  );
}

function stripToPlainText(html: string): string {
  // An unclosed element runs to the end in one match, so hostile mail cannot make this quadratic.
  const withoutBlocks = html
    .replace(/<(style|script)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<\/(p|div|br|li|tr|h[1-6])>/gi, "\n");
  return stripHtmlTags(withoutBlocks, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    fallback: {
      paddingHorizontal: READER_BLOCK_PADDING,
    },
    fallbackText: {
      fontSize: 14,
      lineHeight: 22,
      color: theme.colors.foreground,
    },
    loader: {
      backgroundColor: theme.colors.card,
    },
  });
}
