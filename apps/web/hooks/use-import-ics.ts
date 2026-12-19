import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  formatIcsImportSummary, getErrorMessage,
  type ApiError,
  type ImportICSRequest,
  type ImportICSResponse,
  EVENTS_QUERY_KEY,
} from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";

import { calendarApiService } from "../lib/calendar-api-service";

export function useImportIcs() {
  const queryClient = useQueryClient();
  return useMutation<ImportICSResponse, ApiError, ImportICSRequest>({
    mutationFn: (request) => calendarApiService.importICS(request),
    onSuccess: (result) => {
      // Imported events can land in any month, so every cached range is stale.
      void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
      toast.success(formatIcsImportSummary(result));
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, "Failed to import .ics file"));
    },
  });
}
