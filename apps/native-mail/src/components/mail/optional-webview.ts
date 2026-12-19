type WebViewModule = typeof import("react-native-webview");
type WebViewComponent = WebViewModule["WebView"];

let WebView: WebViewComponent | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  WebView = (require("react-native-webview") as WebViewModule).WebView;
} catch {
  WebView = null;
}

export { WebView };
