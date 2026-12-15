import { HOME_PATH } from "./app-routes";

const AUTH_REDIRECT_FALLBACK_PATH = HOME_PATH;

export type SolaceRuntimeConfig = { apiUrl?: string; appUrl?: string };

declare global {
  interface Window {
    /** Set by `/runtime-config.js`, which runs before any Next.js code. */
    __SOLACE_CONFIG__?: Readonly<SolaceRuntimeConfig>;
  }
}

/** Deployment URLs come from the server's runtime env, so one image serves any environment. */
export function readServerRuntimeConfig(): SolaceRuntimeConfig {
  return {
    apiUrl: process.env.SOLACE_API_URL || undefined,
    appUrl: process.env.SOLACE_APP_URL || undefined,
  };
}

function runtimeUrl(key: keyof SolaceRuntimeConfig) {
  return typeof window === "undefined"
    ? readServerRuntimeConfig()[key]
    : window.__SOLACE_CONFIG__?.[key];
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isLoopbackHost(hostname?: string | null) {
  return Boolean(hostname && LOOPBACK_HOSTS.has(hostname.toLowerCase()));
}

function getBrowserOriginUrl() {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return new URL(window.location.origin);
  } catch {
    return null;
  }
}

function remapLoopbackUrlForBrowser(urlString: string): string {
  const browserOrigin = getBrowserOriginUrl();

  if (!browserOrigin) {
    return urlString;
  }

  try {
    const configuredUrl = new URL(urlString);

    if (
      isLoopbackHost(configuredUrl.hostname) &&
      !isLoopbackHost(browserOrigin.hostname)
    ) {
      configuredUrl.protocol = browserOrigin.protocol;
      configuredUrl.hostname = browserOrigin.hostname;
      return configuredUrl.toString().replace(/\/$/, "");
    }

    return urlString;
  } catch {
    return urlString;
  }
}

/** API base URL precedence: SOLACE_API_URL, then browser origin on port 4001, then localhost. */
export const getApiBaseUrl = () => {
  const apiUrl = runtimeUrl("apiUrl");

  if (apiUrl) {
    return remapLoopbackUrlForBrowser(apiUrl);
  }

  const browserOrigin = getBrowserOriginUrl();
  if (browserOrigin && !isLoopbackHost(browserOrigin.hostname)) {
    const apiUrl = new URL(browserOrigin.origin);
    apiUrl.port = "4001";
    return apiUrl.toString().replace(/\/$/, "");
  }

  return "http://localhost:4001";
};

/** App base URL precedence: SOLACE_APP_URL, then browser origin, then localhost. */
export const getAppBaseUrl = () => {
  const appUrl = runtimeUrl("appUrl");
  if (appUrl) {
    return remapLoopbackUrlForBrowser(appUrl);
  }

  return (
    (typeof window !== "undefined" ? window.location.origin : null) ||
    "http://localhost:4000"
  );
};

// Dot segments normalize `/.//host` to a `//host` pathname, which the browser reads as another origin.
const toAppHref = (target: URL) => {
  const href = `${target.pathname}${target.search}${target.hash}`;
  return /^\/[/\\]/.test(href) ? null : href;
};

const toSafeRelativePath = (path?: string | null) => {
  if (!path || !path.startsWith("/")) {
    return AUTH_REDIRECT_FALLBACK_PATH;
  }

  // `//host`, `/\host` and tab-split variants start with "/" yet resolve to another origin.
  try {
    const appOrigin = new URL(getAppBaseUrl()).origin;
    const target = new URL(path, appOrigin);
    return (
      (target.origin === appOrigin && toAppHref(target)) ||
      AUTH_REDIRECT_FALLBACK_PATH
    );
  } catch {
    return AUTH_REDIRECT_FALLBACK_PATH;
  }
};

const toOrigin = (value?: string | null) => {
  if (!value) return null;

  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

export const getSafeAuthCallbackUrl = (callbackUrl?: string | null) => {
  if (!callbackUrl) return null;

  try {
    const resolvedUrl = new URL(callbackUrl, getAppBaseUrl());
    const allowedOrigins = new Set(
      [
        getAppBaseUrl(),
        getApiBaseUrl(),
        runtimeUrl("appUrl"),
        runtimeUrl("apiUrl"),
      ].flatMap((value) => {
        const origin = toOrigin(value);
        return origin ? [origin] : [];
      }),
    );

    if (!allowedOrigins.has(resolvedUrl.origin)) {
      return null;
    }

    return resolvedUrl.toString();
  } catch {
    return null;
  }
};

export const resolveAuthRedirectTarget = (
  nextPath?: string | null,
  callbackUrl?: string | null,
) => {
  const safeCallbackUrl = getSafeAuthCallbackUrl(callbackUrl);

  if (safeCallbackUrl) {
    const appOrigin = toOrigin(getAppBaseUrl());
    const callbackOrigin = toOrigin(safeCallbackUrl);

    if (appOrigin && callbackOrigin && appOrigin === callbackOrigin) {
      return {
        href:
          toAppHref(new URL(safeCallbackUrl)) ?? toSafeRelativePath(nextPath),
        external: false,
      };
    }

    return {
      href: safeCallbackUrl,
      external: true,
    };
  }

  return {
    href: toSafeRelativePath(nextPath),
    external: false,
  };
};
