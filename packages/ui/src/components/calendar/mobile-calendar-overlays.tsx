import { cn } from "@workspace/ui/lib/utils";
import { CalendarList } from "@workspace/ui/components/layout/calendar-list";
import { SidebarCalendar } from "@workspace/ui/components/navigation/sidebar-calendar";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@workspace/ui/components/ui/drawer";
import { CALENDAR_VIEW_OPTIONS } from "./calendar-view-options";
import type { Calendar, CalendarEvent, CalendarView } from "./types";

const DRAWER_CLASS =
  "w-full overflow-hidden rounded-t-[30px] border-none bg-card p-0 safe-area-inset-bottom sm:max-w-none";

export function MobileCalendarOverlays({
  calendars,
  currentView,
  getCachedEventsForRange,
  subscribeToCachedEvents,
  isCalendarsOpen,
  isQuickNavOpen,
  onCalendarsOpenChange,
  onOpenCalendarManagement,
  onQuickNavOpenChange,
  onViewChange,
  prefetchRange,
  weekStartDay,
  timezone,
}: {
  calendars: Calendar[];
  currentView: CalendarView;
  subscribeToCachedEvents?: (onChange: () => void) => () => void;
  getCachedEventsForRange?: (range: {
    start: Date;
    end: Date;
  }) => CalendarEvent[] | undefined;
  isCalendarsOpen: boolean;
  isQuickNavOpen: boolean;
  onCalendarsOpenChange: (open: boolean) => void;
  onOpenCalendarManagement?: () => void;
  onQuickNavOpenChange: (open: boolean) => void;
  onViewChange: (view: CalendarView) => void;
  prefetchRange?: (range: { start: Date; end: Date }) => void;
  weekStartDay?: number;
  timezone?: string;
}) {
  return (
    <>
      <Drawer open={isQuickNavOpen} onOpenChange={onQuickNavOpenChange} direction="bottom">
        <DrawerContent responsive responsiveHeight="85dvh" className={DRAWER_CLASS}>
          <DrawerTitle className="sr-only">Date and view</DrawerTitle>
          <DrawerDescription className="sr-only">
            Choose how many days to show, or go to a date.
          </DrawerDescription>
          <div className="px-5 pt-5 pb-6">
            <div className="mb-4 grid grid-cols-5 gap-1">
              {CALENDAR_VIEW_OPTIONS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={currentView === value}
                  onClick={() => {
                    onViewChange(value);
                    onQuickNavOpenChange(false);
                  }}
                  className={cn(
                    "h-11 cursor-pointer rounded-[14px] text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    currentView === value
                      ? "bg-muted text-foreground"
                      : "text-foreground/80",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <SidebarCalendar
              getCachedEventsForRange={getCachedEventsForRange}
              subscribeToCachedEvents={subscribeToCachedEvents}
              prefetchRange={prefetchRange}
              onDateSelect={() => onQuickNavOpenChange(false)}
              isMobile={true}
              weekStartDay={weekStartDay}
              timezone={timezone}
            />
          </div>
        </DrawerContent>
      </Drawer>

      <Drawer open={isCalendarsOpen} onOpenChange={onCalendarsOpenChange} direction="bottom">
        <DrawerContent responsive responsiveHeight="85dvh" className={DRAWER_CLASS}>
          <DrawerTitle className="sr-only">Calendars</DrawerTitle>
          <DrawerDescription className="sr-only">
            Choose which calendars to show.
          </DrawerDescription>
          <div className="min-h-0 overflow-y-auto px-2 pt-4 pb-6">
            <CalendarList
              calendars={calendars}
              onManage={
                onOpenCalendarManagement
                  ? () => {
                      onCalendarsOpenChange(false);
                      onOpenCalendarManagement();
                    }
                  : undefined
              }
            />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
