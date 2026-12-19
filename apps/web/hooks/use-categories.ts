"use client";

import * as categories from "@workspace/calendar-client/use-categories";
import { toast } from "@workspace/ui/lib/toast";
import { useSession } from "@/lib/auth-client";
import { calendarApiService } from "@/lib/calendar-api-service";

export { useCategoryDeletePending } from "@workspace/calendar-client/use-category-delete-pending";

function notify(message: string, kind?: "error") {
  if (kind === "error") toast.error(message);
  else toast.success(message);
}

export function useCategories(enabled = true) {
  return categories.useCategories(calendarApiService, enabled);
}

export function useCategoryUsageCounts() {
  return categories.useCategoryUsageCounts(calendarApiService);
}

export function useCreateCategory() {
  const { data: session } = useSession();
  return categories.useCreateCategory(
    calendarApiService,
    notify,
    session?.user?.id ?? "",
    () => `temp-${crypto.randomUUID()}`,
  );
}

export function useUpdateCategory() {
  return categories.useUpdateCategory(calendarApiService, notify);
}

export function useDeleteCategory() {
  return categories.useDeleteCategory(calendarApiService, notify);
}
