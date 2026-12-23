import type { ReactNode } from "react";

/** What a signed-out page tells the person; the accent turns with the theme, so its tint stands apart from the page in both. */
export function AuthNotice({ children }: { children: ReactNode }) {
  return (
    <p className="mb-5 rounded-lg bg-accent/15 p-3 text-sm text-foreground">
      {children}
    </p>
  );
}
