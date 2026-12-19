"use client";

import {
  ThemeProvider as NextThemesProvider,
  type ThemeProviderProps,
} from "next-themes";

// React 19 warns about the next-themes script even though it runs during SSR (pacocoursey/next-themes#385).
if (typeof window !== "undefined" && process.env.NODE_ENV === "development") {
  /* eslint-disable no-console -- Intercept only the next-themes development warning. */
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("Encountered a script tag")
    ) {
      return;
    }
    originalError.apply(console, args);
  };
  /* eslint-enable no-console */
}

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return <NextThemesProvider {...props}>{children}</NextThemesProvider>;
}
