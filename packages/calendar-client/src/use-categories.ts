"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  CATEGORIES_QUERY_KEY,
  CATEGORY_DELETE_MUTATION_KEY,
  EVENTS_QUERY_KEY,
  CATEGORY_USAGE_QUERY_KEY,
  buildOptimisticCategory,
  getErrorMessage,
  insertCategory,
  patchCategory,
  removeCategory,
  replaceCategory,
  sortCategories,
  type CreateCategoryRequest,
  type EventCategory,
  type UpdateCategoryRequest,
} from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";

type CategoriesApi = Pick<
  CalendarApiService,
  | "getCategories"
  | "getCategoryUsageCounts"
  | "createCategory"
  | "updateCategory"
  | "deleteCategory"
>;
type Notify = (message: string, kind?: "error") => void;

type CategoriesSnapshot = { previous: EventCategory[] | undefined };

async function snapshotCategories(
  queryClient: QueryClient,
): Promise<CategoriesSnapshot> {
  await queryClient.cancelQueries({ queryKey: CATEGORIES_QUERY_KEY });
  return {
    previous: queryClient.getQueryData<EventCategory[]>(CATEGORIES_QUERY_KEY),
  };
}

function setCategories(
  queryClient: QueryClient,
  update: (current: EventCategory[] | undefined) => EventCategory[] | undefined,
) {
  queryClient.setQueryData<EventCategory[]>(CATEGORIES_QUERY_KEY, update);
}

function rollbackCategories(
  queryClient: QueryClient,
  context: CategoriesSnapshot | undefined,
) {
  if (context) {
    queryClient.setQueryData(CATEGORIES_QUERY_KEY, context.previous);
  }
}

export function useCategories(api: CategoriesApi, enabled = true) {
  return useQuery({
    queryKey: CATEGORIES_QUERY_KEY,
    queryFn: () => api.getCategories(),
    enabled,
    select: sortCategories,
  });
}

export function useCategoryUsageCounts(api: CategoriesApi) {
  return useQuery({
    queryKey: CATEGORY_USAGE_QUERY_KEY,
    queryFn: ({ signal }) => api.getCategoryUsageCounts(signal),
  });
}

export function useCreateCategory(
  api: CategoriesApi,
  notify: Notify,
  userId: string,
  newTempId: () => string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateCategoryRequest) => api.createCategory(request),
    onMutate: async (request) => {
      const snapshot = await snapshotCategories(queryClient);
      const tempId = newTempId();
      setCategories(queryClient, (current) =>
        insertCategory(
          current,
          buildOptimisticCategory(request, tempId, userId),
        ),
      );
      return { ...snapshot, tempId };
    },
    onSuccess: (saved, _request, context) => {
      setCategories(queryClient, (current) =>
        replaceCategory(current, context.tempId, saved),
      );
      notify("Category created");
    },
    onError: (error, _request, context) => {
      rollbackCategories(queryClient, context);
      notify(getErrorMessage(error, "Failed to create category"), "error");
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY }),
  });
}

export function useUpdateCategory(api: CategoriesApi, notify: Notify) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      request,
    }: {
      id: string;
      request: UpdateCategoryRequest;
    }) => api.updateCategory(id, request),
    onMutate: async ({ id, request }) => {
      const snapshot = await snapshotCategories(queryClient);
      setCategories(queryClient, (current) =>
        patchCategory(current, id, request),
      );
      return snapshot;
    },
    onSuccess: (saved, { id }) => {
      setCategories(queryClient, (current) =>
        replaceCategory(current, id, saved),
      );
      notify("Category saved");
    },
    onError: (error, _input, context) => {
      rollbackCategories(queryClient, context);
      notify(getErrorMessage(error, "Failed to update category"), "error");
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY }),
  });
}

export function useDeleteCategory(api: CategoriesApi, notify: Notify) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: CATEGORY_DELETE_MUTATION_KEY,
    mutationFn: (id: string) => api.deleteCategory(id),
    onMutate: async (id) => {
      const snapshot = await snapshotCategories(queryClient);
      setCategories(queryClient, (current) => removeCategory(current, id));
      return snapshot;
    },
    onSuccess: () => {
      // The server clears this category from its events, so cached events still carry the stale id.
      void queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
      notify("Category deleted");
    },
    onError: (error, _id, context) => {
      rollbackCategories(queryClient, context);
      notify(getErrorMessage(error, "Failed to delete category"), "error");
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY }),
  });
}
