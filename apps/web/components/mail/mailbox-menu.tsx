"use client";

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import {
  restrictToVerticalAxis,
  restrictToParentElement,
} from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import {
  Inbox,
  Send,
  FileText,
  Trash2,
  Archive,
  OctagonAlert,
  Mail,
  GripVertical,
  Settings2,
  Clock,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { createElement, useState, type ReactElement } from "react";
import { DropdownPanel } from "@workspace/ui/solace";
import { cn } from "@workspace/ui/lib/utils";
import type { JmapMailbox, LabelDef } from "@/lib/mail/types";
import {
  getMailboxDisplayName,
  sortMailboxesForSidebar,
} from "@/lib/mail/mail-mailbox-roles";
import { useHiddenMailboxIds } from "@/hooks/use-hidden-mailbox-ids";
import {
  MailboxMenuHeading,
  MailboxMenuLabels,
  MAILBOX_MENU_ROW_CLASS,
  TruncatedNameTooltip,
} from "./mailbox-menu-labels";

function getMailboxIcon(role: string | null | undefined): LucideIcon {
  switch (role?.toLowerCase()) {
    case "inbox":
      return Inbox;
    case "sent":
      return Send;
    case "drafts":
      return FileText;
    case "trash":
      return Trash2;
    case "archive":
      return Archive;
    case "junk":
    case "spam":
      return OctagonAlert;
    default:
      return Mail;
  }
}

function SortableMailboxItem({
  mailbox,
  isSelected,
  onSelect,
}: {
  mailbox: JmapMailbox;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: mailbox.id });
  const name = getMailboxDisplayName(mailbox);

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
      }}
      className="group/item relative"
    >
      <button
        type="button"
        className="absolute top-1/2 right-1 z-10 flex h-8 w-6 -translate-y-1/2 cursor-grab items-center justify-center rounded text-muted-foreground opacity-0 transition-[opacity,color] group-hover/item:opacity-100 hover:text-foreground focus-visible:opacity-100 active:cursor-grabbing pointer-coarse:opacity-100"
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${name}`}
      >
        <GripVertical aria-hidden size={13} strokeWidth={2} />
      </button>
      <TruncatedNameTooltip name={name}>
        <button
          type="button"
          aria-current={isSelected ? "page" : undefined}
          onClick={onSelect}
          className={cn(MAILBOX_MENU_ROW_CLASS, "pr-8", isSelected && "bg-muted font-medium")}
        >
          {createElement(getMailboxIcon(mailbox.role), {
            "aria-hidden": true,
            className: "size-[17px] shrink-0 text-muted-foreground",
          })}
          <span data-sidebar-name className="truncate">
            {name}
          </span>
        </button>
      </TruncatedNameTooltip>
    </li>
  );
}

function mailboxReorderAnnouncements(mailboxes: JmapMailbox[]): Announcements {
  const nameOf = (id: UniqueIdentifier) => {
    const mailbox = mailboxes.find((entry) => entry.id === id);
    return mailbox ? getMailboxDisplayName(mailbox) : "Mailbox";
  };
  return {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} is over ${nameOf(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `${nameOf(active.id)} moved to the place of ${nameOf(over.id)}.`
        : `${nameOf(active.id)} dropped.`,
    onDragCancel: ({ active }) => `Reordering ${nameOf(active.id)} cancelled.`,
  };
}

export interface MailboxMenuProps {
  trigger: ReactElement;
  mailboxes: JmapMailbox[];
  selectedMailboxId: string | null;
  onSelectMailbox: (mailboxId: string) => void;
  onOpenMailboxes: () => void;
  onReorderMailboxes: (reordered: JmapMailbox[]) => void;
  isBusy: boolean;
  labels: LabelDef[];
  activeLabelId: string | null;
  onSelectLabel: (labelId: string) => void;
  onOpenLabels: () => void;
  scheduledCount: number;
  onOpenScheduled: () => void;
}

/** Every mailbox and label, opened from the mailbox title above the list. */
export function MailboxMenu({
  trigger,
  mailboxes,
  selectedMailboxId,
  onSelectMailbox,
  onOpenMailboxes,
  onReorderMailboxes,
  isBusy,
  labels,
  activeLabelId,
  onSelectLabel,
  onOpenLabels,
  scheduledCount,
  onOpenScheduled,
}: MailboxMenuProps) {
  const [open, setOpen] = useState(false);
  const { hiddenIds } = useHiddenMailboxIds();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const sorted = sortMailboxesForSidebar(mailboxes);
  const hidden = new Set(hiddenIds);
  const visibleItems = sorted.filter((mailbox) => !hidden.has(mailbox.id));

  const closeThen = (action: () => void) => {
    setOpen(false);
    action();
  };

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sorted.findIndex((mailbox) => mailbox.id === active.id);
    const newIndex = sorted.findIndex((mailbox) => mailbox.id === over.id);
    onReorderMailboxes(arrayMove(sorted, oldIndex, newIndex));
  }

  return (
    <DropdownPanel
      trigger={trigger}
      open={open}
      onOpenChange={setOpen}
      align="start"
      width={288}
      className="max-h-[min(36rem,var(--radix-popover-content-available-height))] overflow-y-auto overscroll-contain rounded-card p-2"
    >
      <nav aria-label="Mailboxes">
        <MailboxMenuHeading
          action={{
            label: "Mailbox settings",
            icon: <Settings2 aria-hidden size={15} strokeWidth={2} />,
            disabled: isBusy,
            onClick: () => closeThen(onOpenMailboxes),
          }}
        >
          Mailboxes
        </MailboxMenuHeading>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
          accessibility={{
            announcements: mailboxReorderAnnouncements(visibleItems),
          }}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={visibleItems.map((mailbox) => mailbox.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="flex flex-col gap-1">
              {visibleItems.map((mailbox) => (
                <SortableMailboxItem
                  key={mailbox.id}
                  mailbox={mailbox}
                  isSelected={!activeLabelId && selectedMailboxId === mailbox.id}
                  onSelect={() => closeThen(() => onSelectMailbox(mailbox.id))}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        {scheduledCount > 0 ? (
          <button
            type="button"
            onClick={() => closeThen(onOpenScheduled)}
            className={MAILBOX_MENU_ROW_CLASS}
          >
            <Clock aria-hidden className="size-[17px] shrink-0 text-muted-foreground" />
            <span className="truncate">Scheduled ({scheduledCount})</span>
          </button>
        ) : null}
        <MailboxMenuLabels
          labels={labels}
          activeLabelId={activeLabelId}
          isBusy={isBusy}
          onSelectLabel={(labelId) => closeThen(() => onSelectLabel(labelId))}
          onOpenLabels={() => closeThen(onOpenLabels)}
        />
      </nav>
    </DropdownPanel>
  );
}
