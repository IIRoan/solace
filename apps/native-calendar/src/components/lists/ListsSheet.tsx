import React, { useCallback, useState } from "react";
import { BottomSheet } from "@workspace/native-core/components/BottomSheet";
import { SheetPageStack, useSheetPageStack } from "@workspace/native-core/components/sheet/SheetPageStack";
import type { ListsPageState } from "@/hooks/use-lists-page";
import {
  LISTS_COUNTRY_PAGE,
  LISTS_NEW_SECTION_PAGE,
  LISTS_SEARCH_PAGE,
  LISTS_SETTINGS_PAGE,
  listIdeaPageId,
  listMorePageId,
  listSectionPageId,
  listStagePageId,
} from "@/lib/lists-sheet";
import { ListCatSheet } from "./ListCat";
import { ListIdeaPage, ListMorePage, ListStagePage } from "./ListIdeaPage";
import type { ListPlace } from "@workspace/calendar-core";
import { ListMapsProvider, ListMapsSheet, ListPlaceSearchProvider, ListPlaceSheet, type ListPlaceSearchTarget } from "./ListPlaceSheet";
import { ListNewSectionPage, ListSectionPage } from "./ListSectionPages";
import { ListsSearchPage } from "./ListsSearchPage";
import { ListsCountryPage, ListsSettingsPage } from "./ListsSettingsPage";

/** One page of Lists' drawer: an idea, its More and Move to pages, the search through saved ideas, or Lists settings and the pages under it. */
function ListsSheetContent({ pageId, onClose, onBack }: { pageId: string; onClose: () => void; onBack?: () => void }) {
  const ideaId = listIdeaPageId(pageId);
  const sectionId = listSectionPageId(pageId);
  const stageId = listStagePageId(pageId);
  const moreId = listMorePageId(pageId);
  if (ideaId) return <ListIdeaPage id={ideaId} onClose={onClose} onBack={onBack} />;
  if (stageId) return <ListStagePage id={stageId} />;
  if (moreId) return <ListMorePage id={moreId} onClose={onClose} />;
  if (pageId === LISTS_SETTINGS_PAGE) return <ListsSettingsPage />;
  if (pageId === LISTS_COUNTRY_PAGE) return <ListsCountryPage />;
  if (pageId === LISTS_NEW_SECTION_PAGE) return <ListNewSectionPage />;
  if (sectionId) return <ListSectionPage id={sectionId} />;
  return null;
}

function ListsPageStack({ root, active, onClose }: { root: string; active: boolean; onClose: () => void }) {
  const state = useSheetPageStack(root, active);
  // Kept above the pages, because the stack drops the search while an idea's own pages are open over it.
  const [search, setSearch] = useState("");
  return (
    <SheetPageStack
      state={state}
      renderPage={(pageId) =>
        pageId === LISTS_SEARCH_PAGE ? (
          <ListsSearchPage text={search} onChangeText={setSearch} />
        ) : (
          <ListsSheetContent pageId={pageId} onClose={onClose} onBack={pageId === root ? undefined : state.pop} />
        )
      }
    />
  );
}

/** A drawer risen over Lists' drawer, kept to the opening of it that it belongs to, so a later opening never shows it again. */
function useOverSheet<T>(drawer: number, drawerOpen: boolean) {
  const [state, setState] = useState<{ value: T; drawer: number; key: number; open: boolean } | null>(null);
  const show = useCallback((value: T) => setState((current) => ({ value, drawer, key: (current?.key ?? 0) + 1, open: true })), [drawer]);
  return {
    value: state?.value ?? null,
    visible: drawerOpen && state?.open === true && state.drawer === drawer,
    presentKey: state?.key ?? 0,
    show,
    dismiss: () => setState((current) => current && { ...current, open: false }),
  };
}

/** The drawer an idea or Lists settings opens in over the Lists page, each opening starting a fresh page stack at its root, and the place search and maps drawers that rise over it. */
export function ListsSheet({ lists }: { lists: ListsPageState }) {
  const { root, count, open } = lists.sheet;
  const place = useOverSheet<ListPlaceSearchTarget>(count, open);
  const maps = useOverSheet<ListPlace>(count, open);
  if (!lists.enabled) return null;
  return (
    <ListMapsProvider value={maps.show}>
      <BottomSheet visible={open} onDismiss={lists.closeSheet} presentKey={count} snapPoints={[0.92]}>
        <ListPlaceSearchProvider value={place.show}>
          <ListsPageStack key={count} root={root} active={open} onClose={lists.closeSheet} />
        </ListPlaceSearchProvider>
      </BottomSheet>
      <ListCatSheet cat={lists.cat} section={lists.section} onOpen={lists.openIdea} onClose={lists.sendCatToSleep} />
      <ListPlaceSheet search={place.value} visible={place.visible} presentKey={place.presentKey} onDismiss={place.dismiss} />
      <ListMapsSheet place={maps.value} visible={maps.visible} presentKey={maps.presentKey} onDismiss={maps.dismiss} />
    </ListMapsProvider>
  );
}
