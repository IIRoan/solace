import React from "react";
import type { CreateEventRequest } from "@workspace/calendar-core";
import { BottomSheet } from "@workspace/native-core/components/BottomSheet";
import { SheetPageStack, useSheetPageStack } from "@workspace/native-core/components/sheet/SheetPageStack";
import { useDeferredSheetAction } from "@workspace/native-core/hooks/use-deferred-sheet-action";
import type { ListsPageState } from "../../hooks/use-lists-page";
import {
  LISTS_COUNTRY_PAGE,
  LISTS_NEW_SECTION_PAGE,
  LISTS_SETTINGS_PAGE,
  listIdeaPageId,
  listMorePageId,
  listSectionPageId,
  listStagePageId,
} from "../../lib/lists-sheet";
import { useSheet } from "../../providers/SheetProvider";
import { ListIdeaPage, ListMorePage, ListStagePage } from "./ListIdeaPage";
import { ListNewSectionPage, ListSectionPage } from "./ListSectionPages";
import { ListsCountryPage, ListsSettingsPage } from "./ListsSettingsPage";

type Schedule = (values: Partial<CreateEventRequest>) => void;

/** One page of Lists' drawer: an idea, its More and Move to, or Lists settings and the pages under it. */
function ListsSheetContent({ pageId, onClose, onSchedule }: { pageId: string; onClose: () => void; onSchedule: Schedule }) {
  const ideaId = listIdeaPageId(pageId);
  const sectionId = listSectionPageId(pageId);
  const stageId = listStagePageId(pageId);
  const moreId = listMorePageId(pageId);
  if (ideaId) return <ListIdeaPage id={ideaId} onClose={onClose} onSchedule={onSchedule} />;
  if (stageId) return <ListStagePage id={stageId} />;
  if (moreId) return <ListMorePage id={moreId} onClose={onClose} />;
  if (pageId === LISTS_SETTINGS_PAGE) return <ListsSettingsPage />;
  if (pageId === LISTS_COUNTRY_PAGE) return <ListsCountryPage />;
  if (pageId === LISTS_NEW_SECTION_PAGE) return <ListNewSectionPage />;
  if (sectionId) return <ListSectionPage id={sectionId} />;
  return null;
}

function ListsPageStack({
  root,
  active,
  onClose,
  onSchedule,
}: {
  root: string;
  active: boolean;
  onClose: () => void;
  onSchedule: Schedule;
}) {
  const state = useSheetPageStack(root, active);
  return (
    <SheetPageStack
      state={state}
      renderPage={(pageId) => <ListsSheetContent pageId={pageId} onClose={onClose} onSchedule={onSchedule} />}
    />
  );
}

/** The drawer an idea or Lists settings opens in over the Lists page; each opening starts a fresh page stack at its root. */
export function ListsSheet({ lists }: { lists: ListsPageState }) {
  const { openEventSheet } = useSheet();
  const { runAfterClose, onCloseComplete } = useDeferredSheetAction(lists.closeSheet);
  if (!lists.enabled) return null;
  const { root, count, open } = lists.sheet;
  // A scheduled idea opens the new event once this drawer has gone, so the two never slide at once.
  const schedule: Schedule = (values) => runAfterClose(() => openEventSheet({ type: "create", values }));
  return (
    <BottomSheet visible={open} onDismiss={lists.closeSheet} onCloseComplete={onCloseComplete} presentKey={count} snapPoints={[0.92]}>
      <ListsPageStack key={count} root={root} active={open} onClose={lists.closeSheet} onSchedule={schedule} />
    </BottomSheet>
  );
}
