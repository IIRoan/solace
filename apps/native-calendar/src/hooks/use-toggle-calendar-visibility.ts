import { useSetCalendarVisibility } from "@workspace/calendar-client/use-set-calendar-visibility";
import type { Calendar } from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

export function useToggleCalendarVisibility() {
  const { toast } = useToast();
  const { setVisible, pendingCalendarId } = useSetCalendarVisibility(calendarApiService, toast);
  return {
    toggle: (calendar: Calendar) => setVisible(calendar.id, !calendar.isVisible),
    pendingCalendarId,
  };
}
