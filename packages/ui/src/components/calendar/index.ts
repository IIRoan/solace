// Calendar components
export { AgendaView } from "./agenda-view";
export { DayView } from "./day-view";
export { MonthView } from "./month-view";
export { WeekView } from "./week-view";
export { MobileThreeDayView } from "./mobile-three-day-view";
export { EventCalendar, type EventCalendarProps } from "./event-calendar";
export type {
  DraggedEventUpdate,
  MoveRecurringCalendarEvent,
} from "./event-calendar-mutations";
export { EventItem } from "./event-item";
export { SelectedEventProvider } from "./selected-event-context";
export { EventDots } from "./event-dots";
export { EventsPopup } from "./events-popup";
export {
  NotificationManager,
  type EventNotification,
} from "./notification-manager";
export { DraggableEvent } from "./draggable-event";
export { DroppableCell } from "./droppable-cell";
export { EncryptionStatusBadge } from "./encryption-status";
export {
  getEncryptionStatusMeta,
  resolveEncryptionState,
} from "./encryption-status-utils";
export { formatEventDescription } from "./event-description-formatter";
export { CalendarSkeleton } from "./calendar-skeleton";
export { EventLoadingSkeleton } from "./event-loading-skeleton";

// Context providers
export { CalendarDndProvider, useCalendarDnd } from "./calendar-dnd-context";
export {
  CalendarProvider,
  useBootstrapCalendarDate,
  useCalendarContext,
} from "./calendar-context";

// Constants and utilities
export * from "./constants";
export * from "./utils";
export * from "./types";
