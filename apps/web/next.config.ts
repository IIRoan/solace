import path from "node:path";

import { getAllowedNextDevOrigins } from "@workspace/runtime/next-dev";
import type { NextConfig } from "next";

import { SECURITY_HEADER_ROUTES } from "./lib/security-headers";

const repoRoot = path.join(import.meta.dirname, "../..");

const workspacePackages = [
  "@workspace/ui",
  "@workspace/design-tokens",
  "@workspace/calendar-client",
  "@workspace/calendar-core",
  "@workspace/e2ee",
  "@workspace/logger",
  "@workspace/mail-editor",
  "@workspace/mail-reader",
  "@workspace/runtime",
] as const;

const nextConfig: NextConfig = {
  ...(process.env.SOLACE_SELF_HOSTED === "1"
    ? { output: "standalone", outputFileTracingRoot: repoRoot }
    : {}),
  cacheComponents: true,
  partialPrefetching: true,
  allowedDevOrigins: getAllowedNextDevOrigins(),
  reactCompiler: true,
  // Static headers only: the CSP names the runtime SOLACE_API_URL, so proxy.ts sets it per request.
  async headers() {
    return SECURITY_HEADER_ROUTES;
  },
  compiler: {
    removeConsole:
      process.env.NODE_ENV === "production"
        ? { exclude: ["error"] }
        : false,
  },
  transpilePackages: [
    ...workspacePackages,
    "@paper-design/shaders-react",
    "@paper-design/shaders",
  ],
  turbopack: {
    root: repoRoot,
  },
  experimental: {
    // Turbopack's dev SST cache often fails to commit under Windows (Documents/OneDrive locks).
    turbopackFileSystemCacheForDev: process.platform !== "win32",
    turbopackFileSystemCacheForBuild: true,
    turbopackRustReactCompiler: true,
    turbopackLocalPostcssConfig: true,
    optimizePackageImports: [
      "lucide-react",
      "date-fns",
      "@tiptap/react",
      "@tiptap/core",
      "radix-ui",
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "@dnd-kit/utilities",
      "@dnd-kit/modifiers",
    ],
  },
};

export default nextConfig;
