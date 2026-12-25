import React, { useEffect, useMemo, useRef } from "react";
import { Image, Keyboard, StyleSheet, View, type TextInputInstance } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  LIST_STAGES,
  LIST_STAGE_LABELS,
  findListIdeas,
  groupListIdeas,
  listSectionIcon,
  listSectionOf,
  type ListItemContent,
  type ListSection,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { SheetSubPage, useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import { SheetGroup, SheetItem, SheetScroll, SheetSearchField, SheetSection } from "@workspace/native-core/components/sheet/SheetSections";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useNativeListIdeas, useNativeListSections } from "@/hooks/use-lists";
import { resolveEventBlockColor } from "@/lib/calendar-color-utils";
import { LIST_SECTION_FEATHER } from "@/lib/list-section-icons";
import { listIdeaPage } from "@/lib/lists-sheet";

/** Rows drawn at once, since each decodes its idea's picture; the footer says when more match. */
const ROWS_MAX = 40;

function FoundPicture({ content, section }: { content: ListItemContent; section: ListSection }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  if (content.image) return <Image source={{ uri: content.image }} style={styles.picture} accessibilityIgnoresInvertColors />;
  const block = resolveEventBlockColor(section.color, theme);
  return (
    <View style={[styles.picture, styles.icon, { backgroundColor: block.bg }]}>
      <Feather name={LIST_SECTION_FEATHER[listSectionIcon(section)]} size={16} color={block.fg} />
    </View>
  );
}

function searchFooter(text: string, count: number): string | undefined {
  if (!text.trim()) return "Finds ideas in every section and stage by their name, notes, places, to-dos, ingredients and links.";
  if (count === 0) return `Nothing in your lists matches “${text.trim()}”.`;
  return count > ROWS_MAX ? `Showing ${ROWS_MAX} of ${count}. Type more to narrow it down.` : undefined;
}

/** Searches the saved ideas on the device, hidden stages included; a found one opens over the results. */
export function ListsSearchPage({ text, onChangeText }: { text: string; onChangeText: (text: string) => void }) {
  const inputRef = useRef<TextInputInstance>(null);
  const { ideas } = useNativeListIdeas();
  const { sections } = useNativeListSections();
  const { push } = useSheetPageNavigator();
  const groups = groupListIdeas(ideas.data ?? [], null, sections);
  const found = text.trim() ? findListIdeas(LIST_STAGES.flatMap((stage) => groups[stage]), text) : [];

  // Focused once the drawer has risen; coming back to results leaves the keyboard down.
  const starting = useRef(!text);
  useEffect(() => {
    if (!starting.current) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 400);
    return () => clearTimeout(timer);
  }, []);

  return (
    <SheetSubPage title="Search your lists">
      <SheetScroll>
        <SheetSearchField value={text} onChangeText={onChangeText} placeholder="Search your lists" accessibilityLabel="Search your lists" inputRef={inputRef} />
        <SheetSection footer={searchFooter(text, found.length)}>
          {found.length > 0 ? (
            <SheetGroup>
              {found.slice(0, ROWS_MAX).map(({ id, content }) => {
                if (!content) return null;
                const section = listSectionOf(sections, content.kind);
                return (
                  <SheetItem
                    key={id}
                    label={content.title}
                    detail={`${section.label} · ${LIST_STAGE_LABELS[content.stage]}`}
                    leading={<FoundPicture content={content} section={section} />}
                    chevron
                    onPress={() => {
                      Keyboard.dismiss();
                      push(listIdeaPage(id));
                    }}
                  />
                );
              })}
            </SheetGroup>
          ) : null}
        </SheetSection>
      </SheetScroll>
    </SheetSubPage>
  );
}

const createStyles = (theme: ThemeTokens) =>
  StyleSheet.create({
    picture: {
      width: 36,
      height: 50,
      borderRadius: theme.borderRadius.md,
    },
    icon: {
      alignItems: "center",
      justifyContent: "center",
    },
  });
