import React from "react";
import { BottomSheet } from "@workspace/native-core/components/BottomSheet";
import { SheetPageStack, useSheetPageStack } from "@workspace/native-core/components/sheet/SheetPageStack";
import type { ListsPageState } from "../../hooks/use-lists-page";
import {
  LISTS_COUNTRY_PAGE,
  LISTS_NEW_SECTION_PAGE,
  LISTS_SETTINGS_PAGE,
  listIdeaPageId,
  listSectionPageId,
  listStagePageId,
} from "../../lib/lists-sheet";
import { ListIdeaPage, ListStagePage } from "./ListIdeaPage";
import { ListNewSectionPage, ListSectionPage } from "./ListSectionPages";
import { ListsCountryPage, ListsSettingsPage } from "./ListsSettingsPage";

/** One page of Lists' drawer: an idea, its Move to, or Lists settings and the pages under it. */
function ListsSheetContent({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const ideaId = listIdeaPageId(pageId);
  const sectionId = listSectionPageId(pageId);
  const stageId = listStagePageId(pageId);
  if (ideaId) return <ListIdeaPage id={ideaId} onClose={onClose} />;
  if (stageId) return <ListStagePage id={stageId} />;
  if (pageId === LISTS_SETTINGS_PAGE) return <ListsSettingsPage />;
  if (pageId === LISTS_COUNTRY_PAGE) return <ListsCountryPage />;
  if (pageId === LISTS_NEW_SECTION_PAGE) return <ListNewSectionPage />;
  if (sectionId) return <ListSectionPage id={sectionId} />;
  return null;
}

function ListsPageStack({ root, active, onClose }: { root: string; active: boolean; onClose: () => void }) {
  const state = useSheetPageStack(root, active);
  return <SheetPageStack state={state} renderPage={(pageId) => <ListsSheetContent pageId={pageId} onClose={onClose} />} />;
}

/** The drawer an idea or Lists settings opens in over the Lists page; each opening starts a fresh page stack at its root. */
export function ListsSheet({ lists }: { lists: ListsPageState }) {
  if (!lists.enabled) return null;
  const { root, count, open } = lists.sheet;
  return (
    <BottomSheet visible={open} onDismiss={lists.closeSheet} presentKey={count} snapPoints={[0.92]}>
      <ListsPageStack key={count} root={root} active={open} onClose={lists.closeSheet} />
    </BottomSheet>
  );
}
