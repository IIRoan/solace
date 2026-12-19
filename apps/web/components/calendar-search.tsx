"use client";

import dynamic from "next/dynamic";
import { Drawer, DrawerContent, DrawerTitle } from "@workspace/ui/components/ui/drawer";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";

const loadSearchCard = () =>
  import("./calendar-search-card").then((module) => module.CalendarSearchCard);

export const CalendarSearchCard = dynamic(loadSearchCard, { ssr: false });

export function preloadCalendarSearch() {
  void loadSearchCard().catch(() => undefined);
}

/** The same search on phones, where the toolbar has no room for a card. */
export function CalendarSearchDrawer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction="bottom">
      <DrawerContent
        responsive
        responsiveHeight="90svh"
        aria-describedby={undefined}
        className="flex flex-col overflow-hidden border-border/50 bg-popover p-0"
      >
        <VisuallyHidden>
          <DrawerTitle>Search</DrawerTitle>
        </VisuallyHidden>
        <CalendarSearchCard onClose={() => onOpenChange(false)} />
      </DrawerContent>
    </Drawer>
  );
}
