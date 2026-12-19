import React, { useRef, useState } from "react";
import { Alert } from "react-native";
import {
  CATEGORY_NAME_MAX_LENGTH,
  categoryUsageDetail,
  validateCategoryName,
  getErrorMessage,
  type EventCategory,
  type EventColor,
} from "@workspace/calendar-core";
import { useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetCenteredState,
  SheetGroup,
  SheetGroupBlock,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import {
  useCategories,
  useCategoryUsageCounts,
  useDeleteCategory,
  useUpdateCategory,
} from "@/hooks/use-categories";
import { ColorPicker } from "@/components/event/ColorPicker";

export function CategoryEditPage({ id }: { id: string }) {
  const categoriesQuery = useCategories();
  const categories = categoriesQuery.data;
  const category = categories?.find((entry) => entry.id === id);

  if (categoriesQuery.isLoading) {
    return <SheetCenteredState loading message="Loading category…" />;
  }
  if (categoriesQuery.isError) {
    return (
      <SheetCenteredState
        tone="destructive"
        message={getErrorMessage(categoriesQuery.error, "Failed to load category")}
      />
    );
  }
  if (!category || !categories) {
    return <SheetCenteredState tone="destructive" message="Category not found." />;
  }
  return (
    <CategoryEditForm
      key={category.id}
      category={category}
      categories={categories}
      initialName={category.name}
      initialColor={category.color}
    />
  );
}

function CategoryEditForm({
  category,
  categories,
  initialName,
  initialColor,
}: {
  category: EventCategory;
  categories: EventCategory[];
  initialName: string;
  initialColor: EventColor;
}) {
  const { back } = useSheetPageNavigator();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();
  const usageCount = useCategoryUsageCounts().data?.[category.id] ?? category.usageCount;
  const name = useRef(initialName);
  const [color, setColor] = useState<EventColor>(initialColor);
  const [nameError, setNameError] = useState<string>();

  const handleSave = () => {
    const error = validateCategoryName(name.current, categories, category.id);
    setNameError(error);
    if (error) return;
    const trimmed = name.current.trim();
    if (trimmed === category.name && color === category.color) {
      back();
      return;
    }
    updateCategory.mutate(
      {
        id: category.id,
        request: {
          ...(trimmed !== category.name ? { name: trimmed } : {}),
          ...(color !== category.color ? { color } : {}),
        },
      },
      { onSuccess: back },
    );
  };

  const confirmDelete = () => {
    const usage = categoryUsageDetail(usageCount);
    Alert.alert(
      `Delete ${category.name}?`,
      usage
        ? `${usage} will keep their details but lose this category.`
        : "This category is not used by any events.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          // The optimistic removal unmounts this category, so leave the page right away.
          onPress: () => {
            deleteCategory.mutate(category.id);
            back();
          },
        },
      ],
    );
  };

  return (
    <SheetScroll>
      <SheetSection title="Name">
        <SheetGroup>
          <SheetTextField
            // Uncontrolled: on Android a re-render pushing a stale `value` wiped text the keyboard had just entered.
            defaultValue={initialName}
            onChangeText={(value) => {
              name.current = value;
              setNameError(undefined);
            }}
            placeholder="Category name"
            maxLength={CATEGORY_NAME_MAX_LENGTH}
            returnKeyType="done"
            onSubmitEditing={handleSave}
            accessibilityLabel="Category name"
            testID="category-name"
          />
        </SheetGroup>
        {nameError ? <SheetMessage tone="destructive" text={nameError} /> : null}
      </SheetSection>

      <SheetSection title="Color">
        <SheetGroup>
          <SheetGroupBlock>
            <ColorPicker selectedColor={color} onColorSelect={setColor} />
          </SheetGroupBlock>
        </SheetGroup>
      </SheetSection>

      <SheetButton label="Save changes" onPress={handleSave} pending={updateCategory.isPending} />

      <SheetSection footer="Events in this category stay on your calendars.">
        <SheetGroup>
          <SheetItem
            label="Delete category"
            icon="trash-2"
            tone="destructive"
            disabled={deleteCategory.isPending}
            pending={deleteCategory.isPending}
            onPress={confirmDelete}
          />
        </SheetGroup>
      </SheetSection>
    </SheetScroll>
  );
}
