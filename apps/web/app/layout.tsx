import { Toaster } from "@workspace/ui/components/ui/sonner";
import { ThemeProvider } from "@workspace/ui/providers/theme-provider";
import { SurfaceMotionProvider } from "@workspace/ui/providers/surface-motion-provider";
import { solaceSans } from "@workspace/ui/lib/fonts";
import { LoggerBootstrap } from "@/components/logger-bootstrap";
import { RouteTransitionProvider } from "@/components/route-transition-provider";
import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Solace", template: "%s – Solace" },
  description: "Calendar",
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/favicon-512x512.png", sizes: "512x512", type: "image/png" },
      { url: "/favicon.ico", sizes: "32x32", type: "image/x-icon" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Solace",
  },
  other: {
    "apple-mobile-web-app-capable": "yes",
    "apple-mobile-web-app-status-bar-style": "black-translucent",
    "apple-mobile-web-app-title": "Solace",
    "mobile-web-app-capable": "yes",
    "application-name": "Solace",
    // repo-rules-allow theme-tokens-only: OS metadata tile color for Windows, not a styled UI surface.
    "msapplication-TileColor": "#000000",
    "msapplication-tap-highlight": "no",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // repo-rules-allow theme-tokens-only: browser-chrome color metadata; CSS tokens cannot be referenced here.
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning data-scroll-behavior="smooth">
      <body
        className={`${solaceSans.variable} bg-background font-sans antialiased`}
      >
        <Script src="/runtime-config.js" strategy="beforeInteractive" />
        <SurfaceMotionProvider />
        <RouteTransitionProvider>
          <LoggerBootstrap />
          <ThemeProvider
            attribute="class"
            defaultTheme="system"
            enableSystem
            disableTransitionOnChange
          >
            {children}
            <Toaster />
          </ThemeProvider>
        </RouteTransitionProvider>
      </body>
    </html>
  );
}
