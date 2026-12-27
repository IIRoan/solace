import { ArrowLeft } from "lucide-react";
import { shouldShowInvitationActions } from "@workspace/calendar-core";
import {
  Drawer,
  DrawerContent,
  DrawerShell,
  DrawerTitle,
} from "@workspace/ui/components/ui/drawer";

import { EventEditorBody } from "./event-editor-body";
import { EventEditorFooter } from "./event-editor-footer";
import { EventEditorFormHeader } from "./event-editor-header";
import { EventEditorPanelLayer } from "./event-editor-panel";
import { EventEditorPopover } from "./event-editor-popover";
import { EventEditorReadHeader } from "./event-editor-read-header";
import { EventInvitationAnswer } from "./event-invitation-answer";
import type { EventEditorViewProps } from "./types";
import { useEffectEvent as useLatest } from "./use-effect-event";
import { useSaveShortcut } from "./use-save-shortcut";

/** Cancelling an edit returns to the stored event; a new one goes back to the palette when embedded, else closes. */
function cancelHandler({
  close,
  layout,
  onBack,
  onCancelEdit,
  stored,
}: Pick<EventEditorViewProps, "layout" | "onBack" | "onCancelEdit"> & { close: () => void; stored: boolean }) {
  if (stored) return onCancelEdit;
  return layout === "embedded" ? onBack : close;
}

/** The read header for a stored event, or the form header while editing; embedded in the palette it goes back instead of closing. */
function EventEditorViewHeader({
  badgeItem,
  calendars,
  dialogTitle,
  eventForm,
  flags,
  handleEventDelete,
  handleEventDownloadIcs,
  layout,
  onBack,
  onClose,
}: Pick<
  EventEditorViewProps,
  | "badgeItem"
  | "calendars"
  | "dialogTitle"
  | "eventForm"
  | "flags"
  | "handleEventDelete"
  | "handleEventDownloadIcs"
  | "layout"
  | "onBack"
> & { onClose: () => void }) {
  if (flags.isViewMode) {
    return (
      <EventEditorReadHeader
        badgeItem={badgeItem}
        calendar={calendars.find((calendar) => calendar.id === eventForm.eventCalendarId)}
        canEditEvent={flags.canEdit}
        eventForm={eventForm}
        onClose={onClose}
        onDelete={handleEventDelete}
        onDownloadIcs={handleEventDownloadIcs}
      />
    );
  }
  const embedded = layout === "embedded";
  return (
    <EventEditorFormHeader
      badgeItem={badgeItem}
      desktop={layout !== "mobile"}
      dialogTitle={dialogTitle}
      leadingSlot={
        embedded ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="-ml-1 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors cursor-pointer outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeft className="size-4" />
          </button>
        ) : null
      }
      onClose={embedded ? undefined : onClose}
    />
  );
}

export function EventEditorView({
  anchorPosition,
  badgeItem,
  calendars,
  categories,
  confirmsDiscard,
  dialogTitle,
  eventForm,
  flags,
  handleEventDelete,
  handleEventDownloadIcs,
  handleEventSave,
  handleInvitationResponse,
  invitationResponsePending,
  invitationStatus,
  keyboardActive,
  layout,
  localSettings,
  onBack,
  onCancelEdit,
  onLeaveThen,
  onOpenChange,
  open,
  recurringModal,
}: EventEditorViewProps) {
  const close = () => onOpenChange(false);
  const desktop = layout !== "mobile";
  const storedEvent = eventForm.selectedEvent?.id ? eventForm.selectedEvent : null;
  const eventKey = storedEvent?.id ?? "new";
  // The next event can be open before the sheet of the last one says it is gone.
  const clearClosed = useLatest(() => {
    if (!open) eventForm.resetForm();
  });
  useSaveShortcut(open && keyboardActive && !flags.isViewMode, handleEventSave);

  const header = (
    <EventEditorViewHeader
      badgeItem={badgeItem}
      calendars={calendars}
      dialogTitle={dialogTitle}
      eventForm={eventForm}
      flags={flags}
      handleEventDelete={handleEventDelete}
      handleEventDownloadIcs={handleEventDownloadIcs}
      layout={layout}
      onBack={onBack}
      onClose={close}
    />
  );
  const body = (
    <EventEditorBody
      key={eventKey}
      answer={
        shouldShowInvitationActions(storedEvent) ? (
          <EventInvitationAnswer
            className="mt-[22px]"
            pending={invitationResponsePending}
            status={invitationStatus}
            onRespond={handleInvitationResponse}
          />
        ) : null
      }
      eventForm={eventForm}
      isViewMode={flags.isViewMode}
      localSettings={localSettings}
      calendars={calendars}
      categories={categories}
      onSubmit={handleEventSave}
      desktop={desktop}
    />
  );
  const footer = flags.isViewMode ? null : (
    <EventEditorFooter
      canEditEvent={flags.canEdit}
      desktop={desktop}
      eventForm={eventForm}
      handleEventSave={handleEventSave}
      onCancel={cancelHandler({ close, layout, onBack, onCancelEdit, stored: storedEvent !== null })}
    />
  );

  if (layout === "mobile") {
    return (
      <>
        <Drawer
          open={open}
          onOpenChange={onOpenChange}
          // The form clears only after the slide, so the sheet does not empty while it leaves.
          onAnimationEnd={clearClosed}
          direction="bottom"
          modal={true}
          // Swipes and outside taps cannot ask first, so unsaved changes close only through the buttons, which do.
          dismissible={!confirmsDiscard}
        >
          <DrawerContent
            responsive
            responsiveHeight="92dvh"
            aria-describedby={undefined}
            // repo-rules-allow motion-compositor-only: vaul's responsive drawer snaps between real sheet heights, which transform cannot express.
            className="rounded-t-[30px] bg-card border-none flex flex-col gap-0 overflow-hidden pb-0 transition-[max-height,bottom] duration-200 ease-out"
          >
            <DrawerTitle className="sr-only">{dialogTitle}</DrawerTitle>
            <DrawerShell
              data-testid="mobile-event-editor-shell"
              header={header}
              footer={footer}
              bodyClassName="min-h-0"
            >
              <div
                data-testid="mobile-event-editor-main"
                className="flex min-h-0 flex-col overflow-hidden"
              >
                {body}
              </div>
            </DrawerShell>
          </DrawerContent>
        </Drawer>
        {recurringModal}
      </>
    );
  }

  const desktopContent = (
    <>
      {header}
      {body}
      {footer}
    </>
  );

  if (layout === "popover" && anchorPosition) {
    return (
      <EventEditorPopover
        open={open}
        onOpenChange={onOpenChange}
        anchorPosition={anchorPosition}
        ariaLabel={dialogTitle}
        recurringModal={recurringModal}
      >
        {desktopContent}
      </EventEditorPopover>
    );
  }

  if (layout === "embedded") {
    return (
      <>
        {desktopContent}
        {recurringModal}
      </>
    );
  }

  return (
    <>
      <EventEditorPanelLayer
        open={open}
        ariaLabel={dialogTitle}
        confirmsDiscard={confirmsDiscard}
        contentKey={eventKey}
        keyboardActive={keyboardActive}
        onClose={close}
        onLeaveThen={onLeaveThen}
      >
        {desktopContent}
      </EventEditorPanelLayer>
      {recurringModal}
    </>
  );
}
