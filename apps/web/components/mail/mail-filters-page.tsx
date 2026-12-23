import type { ReactNode } from "react";
import { MAIL_FILTERS_LOAD_FAILED, MAIL_FILTERS_OTHER_SCRIPT, type MailFilters } from "@workspace/calendar-core";
import type { MailFiltersController } from "@/hooks/use-mail-filters";
import { PaletteButton, PaletteEmptyState, PaletteView } from "@/components/command-palette/palette-ui";

/** Frame of the sender lists and rules pages: loading, a failed load and another app's script stand in for the content. */
export function MailFiltersPage({
  title,
  subtitle,
  goBack,
  controller,
  children,
}: {
  title: string;
  subtitle: string;
  goBack: () => void;
  controller: MailFiltersController;
  children: (filters: MailFilters) => ReactNode;
}) {
  const { filters, loadFailed, retry } = controller;
  return (
    <PaletteView title={title} subtitle={subtitle} onBack={goBack}>
      {filters?.otherScript ? (
        <PaletteEmptyState>{MAIL_FILTERS_OTHER_SCRIPT}</PaletteEmptyState>
      ) : filters ? (
        children(filters)
      ) : loadFailed ? (
        <PaletteEmptyState>
          {MAIL_FILTERS_LOAD_FAILED}.
          <PaletteButton onClick={retry}>Try again</PaletteButton>
        </PaletteEmptyState>
      ) : (
        <PaletteEmptyState>Loading…</PaletteEmptyState>
      )}
    </PaletteView>
  );
}

/** Quiet explanations at the end of a page, one per line. */
export function MailFilterNotes({ notes }: { notes: readonly string[] }) {
  return (
    <div className="mt-[26px] flex flex-col gap-2 text-[13px] leading-[1.45] text-muted-foreground text-pretty">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}
