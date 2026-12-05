import type { ReactNode } from "react";

/** A row that overhangs the sheet's padding, so its text stays on the sheet's edge; the current one is filled. */
export const DETAILS_ROW_CLASS =
  "rounded-xl text-foreground transition-colors hover:bg-foreground/[0.045] aria-[current=true]:bg-foreground/[0.07]";

export function DetailsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="mt-7 mb-2 text-[13.5px] font-medium text-muted-foreground tabular-nums">{title}</h3>
      {children}
    </section>
  );
}
