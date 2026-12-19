"use client";

import {
  countListIdeasBySection,
  getErrorMessage,
  listSharePartner,
  type ListsPreferences,
} from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";
import {
  useListIdeas,
  useListSections,
  useListsPreferences,
} from "@/hooks/use-lists";
import { ListSectionsSettings } from "@/components/lists/list-sections-settings";
import { ListsSharing, ListsWhereToWatch } from "@/components/lists/lists-settings";
import { PaletteEmptyState, PaletteView } from "@/components/command-palette/palette-ui";

export function ListsPreferencesSettingsView({ goBack }: { goBack: () => void }) {
  const lists = useListIdeas();
  const { sections, save: saveSections } = useListSections();
  const { preferences, save: savePreferences } = useListsPreferences();
  const ideas = lists.ideas.data ?? [];
  const counts = countListIdeasBySection(ideas, sections);
  const shared = listSharePartner(lists.share.data ?? null) !== null;

  const save = (change: Partial<ListsPreferences>) => {
    savePreferences(change).catch((error: unknown) =>
      toast.error(getErrorMessage(error, "Lists settings could not be saved.")),
    );
  };

  return (
    <PaletteView
      title="Lists"
      subtitle="Sections on your board and where films, series, and anime open."
      onBack={goBack}
      showPrivacyFooter
    >
      <div className="mt-5 flex flex-col gap-8">
        <ListSectionsSettings
          sections={sections}
          counts={counts}
          shared={shared}
          save={saveSections}
        />
        <ListsWhereToWatch preferences={preferences} save={save} />
      </div>
    </PaletteView>
  );
}

export function ListsSharingSettingsView({ goBack }: { goBack: () => void }) {
  const lists = useListIdeas();
  return (
    <PaletteView
      title="Sharing"
      subtitle="Share your lists with one person using an encrypted link."
      onBack={goBack}
      showPrivacyFooter
    >
      <div className="mt-5">
        {lists.share.data === undefined ? (
          <PaletteEmptyState>Loading sharing status…</PaletteEmptyState>
        ) : (
          <ListsSharing share={lists.share.data} joinCode={null} />
        )}
      </div>
    </PaletteView>
  );
}
