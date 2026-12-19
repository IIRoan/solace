"use client";

import React, {
  useState,
  useRef,
  useMemo,
  useEffect,
  useLayoutEffect,
  useCallback,
} from "react";
import useEmblaCarousel from "embla-carousel-react";
import { afterPaint, navigateCalendarInstant } from "@workspace/calendar-core";
import {
  MobileEventCalendar,
  MobileEventCalendarProps,
} from "./mobile-event-calendar";
import { MobileCalendarOverlays } from "./mobile-calendar-overlays";
import { MobileTopNav } from "@workspace/ui/components/navigation/mobile-top-nav";
import { useCalendarContext } from "./calendar-context";
import { CalendarEvent } from "./types";
import { cn } from "@workspace/ui/lib/utils";

const SLIDES = ["previous", "current", "next"];

interface MobileCalendarWrapperProps extends MobileEventCalendarProps {
  /** The app title row above the calendar. */
  header?: React.ReactNode;
  /** What waits in the other app, under the calendar. */
  footer?: React.ReactNode;
  onOpenCalendarManagement?: () => void;
  onOpenSearch?: () => void;
  subscribeToCachedEvents?: (onChange: () => void) => () => void;
  getCachedEventsForRange?: (range: {
    start: Date;
    end: Date;
  }) => CalendarEvent[] | undefined;
  prefetchRange?: (range: { start: Date; end: Date }) => void;
}

export function MobileCalendarWrapper({
  header,
  footer,
  onOpenCalendarManagement,
  onOpenSearch,
  getCachedEventsForRange,
  subscribeToCachedEvents,
  prefetchRange,
  className,
  ...props
}: MobileCalendarWrapperProps) {
  const [isCalendarsOpen, setIsCalendarsOpen] = useState(false);
  const [isQuickNavOpen, setIsQuickNavOpen] = useState(false);

  const { calendars, currentDate, setCurrentDate, currentView, setCurrentView } =
    useCalendarContext();

  const prevDate = useMemo(
    () => navigateCalendarInstant(currentDate, currentView, -1, props.timezone),
    [currentDate, currentView, props.timezone],
  );
  const nextDate = useMemo(
    () => navigateCalendarInstant(currentDate, currentView, 1, props.timezone),
    [currentDate, currentView, props.timezone],
  );

  const handlePrevious = useCallback(() => {
    setCurrentDate(prevDate);
  }, [prevDate, setCurrentDate]);

  const handleNext = useCallback(() => {
    setCurrentDate(nextDate);
  }, [nextDate, setCurrentDate]);

  // Embla Carousel - 3 slides, start on center (index 1)
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: false,
    startIndex: 1,
    align: "start",
    dragFree: false,
    dragThreshold: 20,
    inViewThreshold: 1,
  });

  // Infinite loop logic: on slide change, update date and recenter
  const isScrollingRef = useRef(false);

  const handleSlideSelectRef = useRef(() => {});

  useLayoutEffect(() => {
    handleSlideSelectRef.current = () => {
      if (!emblaApi || isScrollingRef.current) return;
      const newIndex = emblaApi.selectedScrollSnap();

      if (newIndex === 0) {
        isScrollingRef.current = true;
        handlePrevious();
      } else if (newIndex === 2) {
        isScrollingRef.current = true;
        handleNext();
      }
    };
  }, [emblaApi, handlePrevious, handleNext]);

  useEffect(() => {
    if (!emblaApi) return;
    const onSelect = () => {
      handleSlideSelectRef.current();
    };
    emblaApi.on("select", onSelect);
    return () => {
      emblaApi.off("select", onSelect);
    };
  }, [emblaApi]);

  useEffect(() => {
    if (!emblaApi || !isScrollingRef.current) return;
    return afterPaint(() => {
      emblaApi.scrollTo(1, true);
      isScrollingRef.current = false;
    });
  }, [currentDate, emblaApi]);

  return (
    <div className="safe-area-inset-top relative flex h-dvh flex-col overflow-hidden bg-background">
      {header}
      <MobileTopNav
        currentDate={currentDate}
        currentView={currentView}
        eventsLoading={props.eventsLoading}
        weekStartDay={props.weekStartDay}
        timezone={props.timezone}
        onToday={() => setCurrentDate(new Date())}
        onOpenQuickNav={() => setIsQuickNavOpen(true)}
        onOpenSearch={onOpenSearch}
        onOpenCalendars={() => setIsCalendarsOpen(true)}
      />

      <div
        className={cn(
          "relative min-h-0 w-full flex-1 overflow-hidden rounded-t-[30px] bg-card",
          className,
        )}
      >
        <div
          className="h-full overflow-hidden"
          ref={emblaRef}
          style={{ touchAction: "pan-y" }}
        >
          <div className="flex h-full">
            {[prevDate, currentDate, nextDate].map((date, index) => (
              <div
                key={SLIDES[index]}
                className="h-full min-w-0"
                style={{ flex: "0 0 100%", touchAction: "pan-y" }}
                inert={index !== 1}
              >
                <MobileEventCalendar {...props} currentDateOverride={date} />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="shrink-0 bg-card px-3.5 pb-[max(12px,env(safe-area-inset-bottom))]">
        {footer}
      </div>

      <MobileCalendarOverlays
        calendars={calendars}
        currentView={currentView}
        getCachedEventsForRange={getCachedEventsForRange}
        subscribeToCachedEvents={subscribeToCachedEvents}
        isCalendarsOpen={isCalendarsOpen}
        isQuickNavOpen={isQuickNavOpen}
        onCalendarsOpenChange={setIsCalendarsOpen}
        onOpenCalendarManagement={onOpenCalendarManagement}
        onQuickNavOpenChange={setIsQuickNavOpen}
        onViewChange={setCurrentView}
        prefetchRange={prefetchRange}
        weekStartDay={props.weekStartDay}
        timezone={props.timezone}
      />
    </div>
  );
}
