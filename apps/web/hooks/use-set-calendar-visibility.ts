import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CALENDARS_QUERY_KEY, getErrorMessage, type Calendar } from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";

import { calendarApiService } from "@/lib/calendar-api-service";

const MUTATION_KEY = ["calendar-visibility"] as const;

/** Shows or hides a calendar at once on every screen that reads the calendars, and puts it back when that is not saved. */
export function useSetCalendarVisibility() {
  const queryClient = useQueryClient();
  const show = (calendarId: string, isVisible: boolean) =>
    queryClient.setQueryData<Calendar[]>(CALENDARS_QUERY_KEY, (calendars) =>
      calendars?.map((calendar) => (calendar.id === calendarId ? { ...calendar, isVisible } : calendar)),
    );

  const { mutate } = useMutation({
    mutationKey: MUTATION_KEY,
    // One after another, so the last of two quick toggles is the one stored.
    scope: { id: MUTATION_KEY[0] },
    mutationFn: ({ calendarId, isVisible }: { calendarId: string; isVisible: boolean }) =>
      calendarApiService.updateCalendar(calendarId, { isVisible }),
    onMutate: async ({ calendarId, isVisible }) => {
      await queryClient.cancelQueries({ queryKey: CALENDARS_QUERY_KEY });
      show(calendarId, isVisible);
    },
    onError: (error, { calendarId, isVisible }) => {
      show(calendarId, !isVisible);
      toast.error(getErrorMessage(error, "Failed to update calendar visibility"));
    },
    onSettled: () => {
      // Read while another toggle waits, the list would show that calendar as it was.
      if (queryClient.isMutating({ mutationKey: MUTATION_KEY }) > 1) return;
      void queryClient.invalidateQueries({ queryKey: CALENDARS_QUERY_KEY });
    },
  });

  return (calendarId: string, isVisible: boolean) => mutate({ calendarId, isVisible });
}
