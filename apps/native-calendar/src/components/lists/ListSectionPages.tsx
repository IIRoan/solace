import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  LIST_SECTIONS_MAX,
  LIST_SECTION_ICONS,
  LIST_SECTION_ICON_LABELS,
  LIST_SECTION_LABEL_MAX,
  PRESET_COLOR_OPTIONS,
  addListSection,
  changeListSection,
  countListIdeasBySection,
  isHexColor,
  isListKind,
  listSectionIcon,
  listSectionOf,
  listSectionRemovedMessage,
  listSharePartner,
  newListSection,
  parseListSectionHex,
  removeListSection,
  unusedListSectionColor,
  type ListSectionIcon,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { SheetSubPage, useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetGroup,
  SheetGroupBlock,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useNativeListIdeas, useNativeListSections } from "../../hooks/use-lists";
import { resolveEventBlockColor } from "../../lib/calendar-color-utils";
import { LIST_SECTION_FEATHER } from "../../lib/list-section-icons";
import { LISTS_NEW_SECTION_PAGE, listSectionPage } from "../../lib/lists-sheet";
import { ColorPicker } from "../event/ColorPicker";

function useSectionStyles() {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return { theme, styles };
}

/** A section as a pill in its own colour, with its icon. */
function SectionPill({
  label,
  color,
  icon,
  onPress,
}: {
  label: string;
  color: string;
  icon: ListSectionIcon;
  onPress?: () => void;
}) {
  const { theme, styles } = useSectionStyles();
  const block = resolveEventBlockColor(color, theme);
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      testID={onPress ? "list-section-edit" : undefined}
      style={({ pressed }) => [styles.pill, { backgroundColor: block.bg }, pressed && styles.pressed]}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={label}
    >
      <Feather name={LIST_SECTION_FEATHER[icon]} size={16} color={block.fg} />
      <Text style={[styles.pillLabel, { color: block.fg }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The board's sections in Lists settings as pills, each opening its name, icon and color. */
export function ListSectionsSection() {
  const { styles } = useSectionStyles();
  const { push } = useSheetPageNavigator();
  const { sections } = useNativeListSections();
  const { share } = useNativeListIdeas();
  const shared = listSharePartner(share.data ?? null) !== null;
  return (
    <SheetSection
      title="Sections"
      footer={`Sections you add keep notes and links.${shared ? " You both see the same sections." : ""}`}
    >
      <View style={styles.pills}>
        {sections.map((section) => (
          <SectionPill
            key={section.id}
            label={section.label}
            color={section.color}
            icon={listSectionIcon(section)}
            onPress={() => push(listSectionPage(section.id))}
          />
        ))}
        {sections.length < LIST_SECTIONS_MAX ? (
          <Pressable
            onPress={() => push(LISTS_NEW_SECTION_PAGE)}
            style={({ pressed }) => [styles.pill, styles.addPill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="New section"
          >
            <Feather name="plus" size={16} style={styles.addLabel} />
            <Text style={[styles.pillLabel, styles.addLabel]}>Add</Text>
          </Pressable>
        ) : null}
      </View>
    </SheetSection>
  );
}

function SectionFields({
  label,
  initialLabel,
  color,
  icon,
  onLabel,
  onColor,
  onIcon,
  onSubmit,
}: {
  label: string;
  initialLabel: string;
  color: string;
  icon: ListSectionIcon;
  onLabel: (label: string) => void;
  onColor: (color: string) => void;
  onIcon: (icon: ListSectionIcon) => void;
  onSubmit: () => void;
}) {
  const { theme, styles } = useSectionStyles();
  const block = resolveEventBlockColor(color, theme);
  const [hex, setHex] = useState(isHexColor(color) ? color.slice(1) : "");
  const [hexError, setHexError] = useState(false);
  return (
    <>
      <SheetSection>
        <View style={styles.preview}>
          <SectionPill label={label.trim() || "Section name"} color={color} icon={icon} />
        </View>
      </SheetSection>
      <SheetSection title="Name">
        <SheetGroup>
          <SheetTextField
            // Uncontrolled, like the category name, so a re-render never wipes text the keyboard just entered.
            defaultValue={initialLabel}
            onChangeText={onLabel}
            placeholder="Section name"
            maxLength={LIST_SECTION_LABEL_MAX}
            returnKeyType="done"
            onSubmitEditing={onSubmit}
            accessibilityLabel="Section name"
            testID="list-section-name"
          />
        </SheetGroup>
      </SheetSection>
      <SheetSection title="Icon">
        <SheetGroup>
          <SheetGroupBlock>
            <View style={styles.icons} accessibilityRole="radiogroup">
              {LIST_SECTION_ICONS.map((option) => {
                const selected = option === icon;
                return (
                  <Pressable
                    key={option}
                    onPress={() => onIcon(option)}
                    style={({ pressed }) => [
                      styles.iconCell,
                      selected && { backgroundColor: block.bg },
                      pressed && !selected && styles.pressed,
                    ]}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={LIST_SECTION_ICON_LABELS[option]}
                  >
                    <Feather
                      name={LIST_SECTION_FEATHER[option]}
                      size={20}
                      color={selected ? block.fg : theme.colors.mutedForeground}
                    />
                  </Pressable>
                );
              })}
            </View>
          </SheetGroupBlock>
        </SheetGroup>
      </SheetSection>
      <SheetSection title="Color" footer="Or type any color as six hex digits.">
        <SheetGroup>
          <SheetGroupBlock>
            <ColorPicker
              selectedColor={color}
              onColorSelect={(picked) => {
                const preset = PRESET_COLOR_OPTIONS.find((option) => option.value === picked);
                if (!preset) return;
                setHex("");
                setHexError(false);
                onColor(preset.value);
              }}
            />
          </SheetGroupBlock>
          <SheetTextField
            value={hex}
            onChangeText={(text) => {
              setHex(text);
              setHexError(false);
              const typed = parseListSectionHex(text);
              if (typed) onColor(typed);
            }}
            onEndEditing={(event) => {
              const text = event.nativeEvent.text;
              setHexError(text.trim() !== "" && parseListSectionHex(text) === null);
            }}
            placeholder="Custom hex, like 5E8C6A"
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={7}
            accessibilityLabel="Custom color, as hex"
          />
        </SheetGroup>
        {hexError ? <SheetMessage tone="destructive" text="Use 6 hex digits, like 5E8C6A." /> : null}
      </SheetSection>
    </>
  );
}

/** One section's name, icon and color; a section of the user's own can also be removed, its ideas moving to Dates. */
export function ListSectionPage({ id }: { id: string }) {
  const { back } = useSheetPageNavigator();
  const { toast } = useToast();
  const { sections, save } = useNativeListSections();
  const { ideas } = useNativeListIdeas();
  const index = sections.findIndex((section) => section.id === id);
  const section = sections[index];
  const [label, setLabel] = useState(section?.label ?? "");
  const [color, setColor] = useState<string | null>(null);
  const [icon, setIcon] = useState<ListSectionIcon | null>(null);
  if (!section) {
    return (
      <SheetSubPage title="Section" backLabel="Back to Lists settings">
        <SheetScroll>
          <SheetMessage text="This section was removed." />
        </SheetScroll>
      </SheetSubPage>
    );
  }
  const shownColor = color ?? section.color;
  const shownIcon = icon ?? listSectionIcon(section);
  const saveChanges = () => {
    const name = label.trim() || section.label;
    if (name !== section.label || shownColor !== section.color || shownIcon !== listSectionIcon(section)) {
      save((current) => changeListSection(current, section.id, { label: name, color: shownColor, icon: shownIcon }));
    }
    back();
  };
  const remove = () => {
    const count = countListIdeasBySection(ideas.data ?? [], sections)[section.id] ?? 0;
    save((current) => removeListSection(current, section.id));
    back();
    toast(listSectionRemovedMessage(sections, section, count), "success", {
      action: { label: "Undo", onPress: () => save((current) => addListSection(current, section, index)) },
    });
  };
  return (
    <SheetSubPage title={section.label} backLabel="Back to Lists settings">
      <SheetScroll>
        <SectionFields
          label={label}
          initialLabel={section.label}
          color={shownColor}
          icon={shownIcon}
          onLabel={setLabel}
          onColor={setColor}
          onIcon={setIcon}
          onSubmit={saveChanges}
        />
        <SheetButton label="Save changes" onPress={saveChanges} />
        {isListKind(section.id) ? null : (
          <SheetSection footer={`Its ideas move to ${listSectionOf(sections, "date").label}.`}>
            <SheetGroup>
              <SheetItem label="Remove section" icon="trash-2" tone="destructive" onPress={remove} />
            </SheetGroup>
          </SheetSection>
        )}
      </SheetScroll>
    </SheetSubPage>
  );
}

/** A section of the user's own: its name, icon and color. */
export function ListNewSectionPage() {
  const { back } = useSheetPageNavigator();
  const { sections, save } = useNativeListSections();
  const [label, setLabel] = useState("");
  const [color, setColor] = useState<string>(() => unusedListSectionColor(sections));
  const [icon, setIcon] = useState<ListSectionIcon>("star");
  const add = () => {
    const name = label.trim();
    if (!name) return;
    const section = newListSection(name, color, icon);
    save((current) => addListSection(current, section));
    back();
  };
  return (
    <SheetSubPage title="New section" backLabel="Back to Lists settings">
      <SheetScroll>
        <SectionFields
          label={label}
          initialLabel=""
          color={color}
          icon={icon}
          onLabel={setLabel}
          onColor={setColor}
          onIcon={setIcon}
          onSubmit={add}
        />
        <SheetButton label="Add section" disabled={label.trim() === ""} onPress={add} />
      </SheetScroll>
    </SheetSubPage>
  );
}

const ICON_CELL = 44;

function createStyles(theme: ThemeTokens) {
  const view = {
    pills: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing["2"],
    },
    pill: {
      minHeight: 44,
      maxWidth: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingLeft: theme.spacing["3"],
      paddingRight: theme.spacing["4"],
      borderRadius: theme.borderRadius.full,
    },
    addPill: {
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    pressed: {
      opacity: 0.6,
    },
    preview: {
      flexDirection: "row",
    },
    icons: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing["1"],
    },
    iconCell: {
      width: ICON_CELL,
      height: ICON_CELL,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.xl,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    pillLabel: {
      flexShrink: 1,
      fontSize: 15,
      lineHeight: 20,
      fontWeight: "500",
    },
    addLabel: {
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
