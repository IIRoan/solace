"use client";

import type { ReactNode, Ref } from "react";
import { PaletteBesideContext } from "./palette-beside-context";
import { TransitionContainer } from "./transition-container";

/** The bare-canvas sidebar on the left and one raised sheet beside it on the right. */
export function PaletteBesidePanes({
  list,
  detail,
  detailKey,
  nested,
  detailRef,
}: {
  list: ReactNode;
  detail: ReactNode;
  detailKey: string;
  nested: boolean;
  detailRef: Ref<HTMLElement>;
}) {
  return (
    <>
      <aside className="flex min-h-0 flex-col bg-background">{list}</aside>
      <div className="flex min-h-0 min-w-0 flex-col p-4 pl-0">
        <section
          ref={detailRef}
          tabIndex={-1}
          aria-label="Details"
          data-palette-detail
          className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[22px] bg-card shadow-[var(--shadow-border)] outline-none focus-visible:ring-2 focus-visible:ring-ring [--palette-view-height:100%] [--palette-view-max-height:100%]"
        >
          <PaletteBesideContext.Provider value={{ nested }}>
            <TransitionContainer viewKey={detailKey} navigationDepth={nested ? 1 : 0} fill>
              {detail}
            </TransitionContainer>
          </PaletteBesideContext.Provider>
        </section>
      </div>
    </>
  );
}
