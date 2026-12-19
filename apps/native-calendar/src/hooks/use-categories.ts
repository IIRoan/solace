import * as categories from "@workspace/calendar-client/use-categories";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { generateOptimisticId } from "../lib/optimistic-events";

export { useCategoryDeletePending } from "@workspace/calendar-client/use-category-delete-pending";

export function useCategories(enabled = true) {
  return categories.useCategories(calendarApiService, enabled);
}

export function useCategoryUsageCounts() {
  return categories.useCategoryUsageCounts(calendarApiService);
}

export function useCreateCategory() {
  const { user } = useAuth();
  const { toast } = useToast();
  return categories.useCreateCategory(
    calendarApiService,
    toast,
    user?.id ?? "",
    generateOptimisticId,
  );
}

export function useUpdateCategory() {
  const { toast } = useToast();
  return categories.useUpdateCategory(calendarApiService, toast);
}

export function useDeleteCategory() {
  const { toast } = useToast();
  return categories.useDeleteCategory(calendarApiService, toast);
}
