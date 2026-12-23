import { WebView } from "./optional-webview";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Platform, StyleSheet, Text, View, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import { stripHtmlTags, type EmailAppearance } from "@workspace/calendar-core";
import {
  buildMailReaderShellDocument,
  mailReaderBootScript,
  mailReaderQuotesScript,
  mailReaderRenderScript,
  parseMailReaderMessage,
  type MailReaderAnalysis,
  type MailReaderRenderPayload,
} from "@workspace/mail-reader/protocol";
import { MAIL_READER_WEBVIEW_SCRIPT } from "@workspace/mail-reader/webview-script";

import { READER_BLOCK_PADDING } from "./mail-reader-layout";

type WebViewMessageEvent =
  import("react-native-webview/lib/WebViewTypes").WebViewMessageEvent;
type ShouldStartLoadRequest =
  import("react-native-webview/lib/WebViewTypes").ShouldStartLoadRequest;

export type MailLinkPress = (link: { href: string; text: string }) => void;

type RenderRequest = Omit<MailReaderRenderPayload, "page">;

const SHELL = { html: buildMailReaderShellDocument({ hiddenUntilLoaded: Platform.OS === "android" }) };

interface HtmlEmailViewProps {
  messageId: string;
  html: string;
  appIsDark: boolean;
  emailAppearance: EmailAppearance;
  flipped: boolean;
  quotesShown: boolean;
  theme: ThemeTokens;
  blockRemoteImages?: boolean;
  blockTrackingPixels?: boolean;
  style?: ViewStyle;
  onLinkPress: MailLinkPress;
  onAnalysis: (analysis: MailReaderAnalysis) => void;
  /** Covers the page until it has loaded. */
  loader: ReactNode;
}

export function HtmlEmailView({
  messageId,
  html,
  appIsDark,
  emailAppearance,
  flipped,
  quotesShown,
  theme,
  blockRemoteImages = true,
  blockTrackingPixels = true,
  style,
  onLinkPress,
  onAnalysis,
  loader,
}: HtmlEmailViewProps) {
  const [selection, setSelection] = useState({ messageId, visit: 0 });
  if (selection.messageId !== messageId) {
    setSelection({ messageId, visit: selection.visit + 1 });
  }
  const [loadedVisit, setLoadedVisit] = useState<number | null>(null);
  const [height, setHeight] = useState({ messageId, value: 400 });
  const webViewHeight = height.messageId === messageId ? height.value : 400;
  const [renderedLight, setRenderedLight] = useState<string | null>(null);
  const styles = createStyles(theme);

  if (!WebView) {
    return (
      <View style={[styles.fallback, style]}>
        <Text style={styles.fallbackText}>{stripToPlainText(html)}</Text>
      </View>
    );
  }

  // The mail lies straight on the sheet; one kept light in the dark theme gets a light canvas of its own.
  const ownCanvas = appIsDark && renderedLight === messageId;
  // Quotes always start hidden; the reader toggles them inside the loaded frame.
  const request: RenderRequest = {
    input: { html, appIsDark, emailAppearance, flipped, blockRemoteImages, blockTrackingPixels, darkCanvas: theme.colors.card },
    frame: { canvas: theme.colors.card, padding: `0px ${READER_BLOCK_PADDING}px`, fontSize: 14 },
    lightFrame: appIsDark ? { canvas: theme.colors.foreground, padding: `${READER_BLOCK_PADDING}px`, fontSize: 14 } : undefined,
    quotesShown: false,
  };

  return (
    <HtmlEmailDocument
      messageId={messageId}
      request={request}
      quotesShown={quotesShown}
      canvasColor={ownCanvas ? theme.colors.foreground : theme.colors.card}
      theme={theme}
      style={style}
      onLinkPress={onLinkPress}
      onAnalysis={(analysis) => {
        setRenderedLight(analysis.renderedDark ? null : messageId);
        onAnalysis(analysis);
      }}
      loader={loadedVisit === selection.visit ? null : loader}
      onReady={() => setLoadedVisit(selection.visit)}
      height={webViewHeight}
      onHeight={(value) => setHeight({ messageId, value })}
    />
  );
}

function HtmlEmailDocument({
  messageId,
  request,
  quotesShown,
  canvasColor,
  theme,
  style,
  onLinkPress,
  onAnalysis,
  loader,
  onReady,
  height,
  onHeight,
}: {
  messageId: string;
  request: RenderRequest;
  quotesShown: boolean;
  canvasColor: string;
  theme: ThemeTokens;
  style?: ViewStyle;
  onLinkPress: MailLinkPress;
  onAnalysis: (analysis: MailReaderAnalysis) => void;
  loader: ReactNode;
  onReady: () => void;
  height: number;
  onHeight: (value: number) => void;
}) {
  const requestKey = JSON.stringify(request);
  // Native messages reach the latest callback, so each rendered document needs its own bridge identity.
  const [page, setPage] = useState({ messageId, requestKey, request, sequence: 0 });
  if (page.messageId !== messageId || page.requestKey !== requestKey) {
    setPage({ messageId, requestKey, request, sequence: page.sequence + 1 });
  }
  const rendererId = useId();
  const bootPage = `${rendererId}:boot`;
  const pageId = `${rendererId}:${page.sequence}`;
  const webView = useRef<import("react-native-webview").WebView<unknown>>(null);
  const [bootCount, setBootCount] = useState(0);
  useLayoutEffect(() => {
    if (bootCount === 0) return;
    webView.current?.injectJavaScript(mailReaderRenderScript({ ...page.request, page: pageId }));
  }, [bootCount, page, pageId]);
  useLayoutEffect(() => {
    if (bootCount === 0) return;
    webView.current?.injectJavaScript(mailReaderQuotesScript(pageId, quotesShown));
  }, [bootCount, pageId, quotesShown]);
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
  const pendingTestId = bootCount === 0 ? "mail-html-body-booting" : "mail-html-body-loading";
  const pending = () => {
    if (isCurrent()) setLoadedPage(null);
  };
  const styles = createStyles(theme);
  if (!WebView) return null;

  // The shell can finish booting through an earlier listener after the displayed message changes.
  const shellLoaded = () => {
    if (currentPage.current !== null) setBootCount((count) => count + 1);
  };
  const onMessage = (event: WebViewMessageEvent) => {
    const message = parseMailReaderMessage(event.nativeEvent.data);
    if (!message) return;
    if (message.type === "boot") {
      if (message.page === bootPage) shellLoaded();
      return;
    }
    if (!isCurrent() || message.page !== pageId) return;
    if (message.type === "ready") {
      setLoadedPage(pageId);
      onReady();
    } else if (message.type === "height") {
      if (message.height > 20) onHeight(message.height);
    } else if (message.type === "link") {
      onLinkPress({ href: message.href, text: message.text });
    } else {
      onAnalysis(message.analysis);
    }
  };

  // Only document-bound bridge messages may open links; native navigation has no document identity.
  const onShouldStartLoadWithRequest = (navigation: ShouldStartLoadRequest) => {
    return (
      isCurrent() &&
      (navigation.url === "about:blank" ||
        (navigation.url === "about:srcdoc" && navigation.isTopFrame === false))
    );
  };

  return (
    <View
      testID={isLoaded ? "mail-html-body-ready" : pendingTestId}
      style={[{ height }, style]}
    >
      <WebView
        ref={webView}
        testID="mail-html-body"
        // data: is listed only so it reaches onShouldStartLoadWithRequest and is refused there; mailto/tel so the library never hands them to Linking.
        originWhitelist={[
          "about:blank",
          "about:srcdoc",
          "data:",
          "http://*",
          "https://*",
          "mailto:*",
          "tel:*",
        ]}
        source={SHELL}
        // The reader script runs in the shell page; the mail itself stays in a frame without scripts.
        injectedJavaScript={`${MAIL_READER_WEBVIEW_SCRIPT};${mailReaderBootScript(bootPage)}`}
        // Native load also starts a shell whose injected boot notification was missed.
        onLoad={shellLoaded}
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
