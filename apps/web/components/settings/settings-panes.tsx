"use client";

import type { ReactNode, Ref } from "react";
import { cn } from "@workspace/ui/lib/utils";
import { PaletteBesideContext } from "@/components/command-palette/palette-beside-context";
import { TransitionContainer } from "@/components/command-palette/transition-container";

/** The bare-canvas sidebar on the left and one raised sheet beside it on the right. */
export function SettingsPanes({
  beside,
  depth,
  list,
  detail,
  detailKey,
  detailRef,
}: {
  list: ReactNode;
  detail: ReactNode;
  detailKey: string;
  beside: boolean;
  depth: number;
  detailRef: Ref<HTMLElement>;
}) {
  const nested = depth > 1;
  // Keep the detail subtree mounted when a resize hides the sidebar.
  return (
    <div
      className={cn(
        "h-dvh overflow-hidden bg-background [--palette-view-height:100%] [--palette-view-max-height:100%]",
        beside
          ? "grid w-full grid-cols-[272px_minmax(0,1fr)]"
          : "flex min-h-0 flex-col pt-[env(safe-area-inset-top)]",
      )}
    >
      {beside || !nested ? <aside className="flex min-h-0 flex-1 flex-col">{list}</aside> : null}
      {beside || nested ? (
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", beside ? "p-4 pl-0" : "mt-2")}>
          <section
            ref={detailRef}
            tabIndex={-1}
            aria-label="Details"
            data-palette-detail
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring",
              beside ? "rounded-sheet" : "rounded-t-[30px]",
            )}
          >
            <PaletteBesideContext.Provider value={beside ? { nested } : null}>
              <TransitionContainer viewKey={detailKey} navigationDepth={depth} fill>
                {detail}
              </TransitionContainer>
            </PaletteBesideContext.Provider>
          </section>
        </div>
      ) : null}
    </div>
  );
}
