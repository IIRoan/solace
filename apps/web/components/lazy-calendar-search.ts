"use client";

import dynamic from "next/dynamic";

const loadSearchCard = () =>
  import("./calendar-search-card").then((module) => module.CalendarSearchCard);

export const CalendarSearchCard = dynamic(loadSearchCard, { ssr: false });

export function preloadCalendarSearch() {
  void loadSearchCard().catch(() => undefined);
}
