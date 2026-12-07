import React from "react";
import { HeaderIconButton } from "@workspace/native-core/components/layout/HeaderIconButton";
import { SheetSubPage, useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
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
import { ListsBoardPage } from "./ListsBoardPage";
import { ListsCountryPage, ListsSettingsPage } from "./ListsSettingsPage";

/** One Lists page with its chrome, hosted by the account drawer's page stack. */
export function ListsSheetContent({ pageId, rootBackLabel }: { pageId: string; rootBackLabel: string }) {
  const { push } = useSheetPageNavigator();
  const ideaId = listIdeaPageId(pageId);
  const sectionId = listSectionPageId(pageId);
  const stageId = listStagePageId(pageId);
  if (ideaId) return <ListIdeaPage id={ideaId} />;
  if (stageId) return <ListStagePage id={stageId} />;
  if (pageId === LISTS_SETTINGS_PAGE) return <ListsSettingsPage />;
  if (pageId === LISTS_COUNTRY_PAGE) return <ListsCountryPage />;
  if (pageId === LISTS_NEW_SECTION_PAGE) return <ListNewSectionPage />;
  if (sectionId) return <ListSectionPage id={sectionId} />;
  return (
    <SheetSubPage
      title="Lists"
      backLabel={rootBackLabel}
      rightAction={
        <HeaderIconButton name="settings" onPress={() => push(LISTS_SETTINGS_PAGE)} accessibilityLabel="Lists settings" />
      }
    >
      <ListsBoardPage />
    </SheetSubPage>
  );
}
