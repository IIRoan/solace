"use client";

import type { ReactNode, Ref } from "react";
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
  if (!beside) {
    return (
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] [--palette-view-height:100%] [--palette-view-max-height:100%]">
        {nested ? (
          <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[30px] bg-card">
            <TransitionContainer viewKey={detailKey} navigationDepth={depth} fill>
              {detail}
            </TransitionContainer>
          </div>
        ) : list}
      </div>
    );
  }
  return (
    <div className="grid h-dvh w-full grid-cols-[272px_minmax(0,1fr)] overflow-hidden bg-background">
      <aside className="flex min-h-0 flex-col bg-background">{list}</aside>
      <div className="flex min-h-0 min-w-0 flex-col p-4 pl-0">
        <section
          ref={detailRef}
          tabIndex={-1}
          aria-label="Details"
          data-palette-detail
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sheet bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring [--palette-view-height:100%] [--palette-view-max-height:100%]"
        >
          <PaletteBesideContext.Provider value={{ nested }}>
            <TransitionContainer viewKey={detailKey} navigationDepth={depth} fill>
              {detail}
            </TransitionContainer>
          </PaletteBesideContext.Provider>
        </section>
      </div>
    </div>
  );
}
