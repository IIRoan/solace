import React, { createContext, use, useEffect, useMemo, useRef, useState } from "react";
import { Image, Keyboard, Pressable, StyleSheet, View, type ImageSourcePropType, type TextInputInstance } from "react-native";
import {
  LIST_MAPS_APPS,
  addListPlace,
  listPlaceFromResult,
  listPlaceFromText,
  listPlaceLabel,
  listPlaceMapsUrl,
  listPlaceResultDetail,
  listPlaceResultKey,
  removeListPlace,
  replaceListPlace,
  withListWhere,
  type ListItemContent,
  type ListMapsApp,
  type ListPlace,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { BottomSheet, BottomSheetHeader, BottomSheetTitle } from "@workspace/native-core/components/BottomSheet";
import { SheetButton, SheetGroup, SheetItem, SheetScroll, SheetSearchField, SheetSection } from "@workspace/native-core/components/sheet/SheetSections";
import { openExternalLink } from "@workspace/native-core/lib/open-external-link";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useNativeListIdeas, useNativeListPlaceSearch, useNativeSaveListIdea } from "../../hooks/use-lists";
import { ListPlaceMap, ListPlaceMark } from "./ListPlaceMap";

// The apps' own icons, from Wikimedia Commons' public-domain copies; the marks stay Apple's and Google's trademarks.
const MAPS_APP_ICONS: Record<ListMapsApp, ImageSourcePropType> = {
  apple: require("../../../assets/maps/apple-maps.png"),
  google: require("../../../assets/maps/google-maps.png"),
};

const MAPS_APP_DETAILS: Record<ListMapsApp, string> = { apple: "Directions and Look Around", google: "Directions and Street View" };

const ListMapsContext = createContext<((place: ListPlace) => void) | null>(null);

/** Lets an idea's places open the maps drawer. */
export function ListMapsProvider({ value, children }: { value: (place: ListPlace) => void; children: React.ReactNode }) {
  return <ListMapsContext value={value}>{children}</ListMapsContext>;
}

/** Opens the drawer that opens a place in a maps app. */
export function useOpenListMaps() {
  const open = use(ListMapsContext);
  if (!open) throw new Error("useOpenListMaps must be used within Lists' drawer");
  return open;
}

/** One Directions button carrying both apps' icons, opening the drawer to pick either. */
export function ListPlaceDirections({ place }: { place: ListPlace }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const openMaps = useOpenListMaps();
  return (
    <Pressable
      onPress={() => openMaps(place)}
      accessibilityRole="button"
      accessibilityLabel={`Directions to ${place.name}`}
      style={({ pressed }) => [styles.directions, pressed && styles.pressed]}
    >
      {LIST_MAPS_APPS.map(({ app }, index) => (
        <View key={app} style={[styles.stacked, index > 0 && styles.stackedNext]}>
          <Image source={MAPS_APP_ICONS[app]} style={styles.stackedIcon} accessibilityIgnoresInvertColors />
        </View>
      ))}
    </Pressable>
  );
}

/** A small drawer over the idea naming each maps app beside its icon; tapping one opens the place there. */
export function ListMapsSheet({
  place,
  visible,
  presentKey,
  onDismiss,
}: {
  place: ListPlace | null;
  visible: boolean;
  presentKey: number;
  onDismiss: () => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <BottomSheet visible={visible} onDismiss={onDismiss} presentKey={presentKey} snapPoints={[0.36]}>
      <BottomSheetHeader>
        <BottomSheetTitle>{place ? `Open ${place.name} in` : ""}</BottomSheetTitle>
      </BottomSheetHeader>
      {place ? (
        <SheetScroll>
          <SheetSection>
            <SheetGroup>
              {LIST_MAPS_APPS.map(({ app, label }) => (
                <SheetItem
                  key={app}
                  label={label}
                  detail={MAPS_APP_DETAILS[app]}
                  leading={<Image source={MAPS_APP_ICONS[app]} style={styles.appIcon} accessibilityIgnoresInvertColors />}
                  chevron
                  accessibilityRole="link"
                  accessibilityLabel={`Open ${place.name} in ${label}`}
                  onPress={() => {
                    openExternalLink(listPlaceMapsUrl(place, app));
                    onDismiss();
                  }}
                />
              ))}
            </SheetGroup>
          </SheetSection>
        </SheetScroll>
      ) : null}
    </BottomSheet>
  );
}

/** What a place search is for: a date's own where, one of an idea's places (`index`), or a new one. */
export type ListPlaceSearchTarget = { id: string; target: "where" | "places"; index?: number };

const ListPlaceSearchContext = createContext<((search: ListPlaceSearchTarget) => void) | null>(null);

/** Lets an idea open the place search over Lists' drawer. */
export function ListPlaceSearchProvider({ value, children }: { value: (search: ListPlaceSearchTarget) => void; children: React.ReactNode }) {
  return <ListPlaceSearchContext value={value}>{children}</ListPlaceSearchContext>;
}

/** Opens the place search over Lists' drawer. */
export function useOpenListPlaceSearch() {
  const open = use(ListPlaceSearchContext);
  if (!open) throw new Error("useOpenListPlaceSearch must be used within Lists' drawer");
  return open;
}

/** The search drawer risen over an idea, the idea dimmed behind it; each opening starts from the place it changes, or empty. */
export function ListPlaceSheet({
  search,
  visible,
  presentKey,
  onDismiss,
}: {
  search: ListPlaceSearchTarget | null;
  visible: boolean;
  presentKey: number;
  onDismiss: () => void;
}) {
  return (
    <BottomSheet visible={visible} onDismiss={onDismiss} presentKey={presentKey} snapPoints={[0.86]}>
      <BottomSheetHeader>
        <BottomSheetTitle>{search ? placeSearchTitle(search) : ""}</BottomSheetTitle>
      </BottomSheetHeader>
      {search ? <ListPlaceSearch key={presentKey} request={search} onDone={onDismiss} /> : null}
    </BottomSheet>
  );
}

/** Apple Maps' places for what is typed, the one tapped shown in a tray with its map and Use, or the typed text itself. */
function ListPlaceSearch({ request, onDone }: { request: ListPlaceSearchTarget; onDone: () => void }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { ideas } = useNativeListIdeas();
  const content = ideas.data?.find((candidate) => candidate.id === request.id)?.content;
  const save = useNativeSaveListIdea(request.id, content);
  const current = placeBeingChanged(content, request);
  const initial = current ? listPlaceLabel(current) : "";
  const [text, setText] = useState(initial);
  // Nothing is on a map until a place is tapped.
  const [pointed, setPointed] = useState(-1);
  const [trayHeight, setTrayHeight] = useState(0);
  const inputRef = useRef<TextInputInstance>(null);
  const search = useNativeListPlaceSearch(text);
  const openMaps = useOpenListMaps();
  const typed = text.trim();
  // The place being changed, left as it was, is never saved again as typed text, which would drop its map.
  const edited = typed !== initial;
  const shown = search.results[pointed] ?? null;

  // Focused once the drawer has risen, like the app's search.
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 400);
    return () => clearTimeout(timer);
  }, []);

  const pick = (place: ListPlace | null) => {
    if (!content || !place) return;
    save(withPickedPlace(content, request, place));
    onDone();
  };

  return (
    <View style={styles.body}>
      <SheetScroll>
        <SheetSearchField
          value={text}
          onChangeText={(next) => {
            setText(next);
            setPointed(-1);
          }}
          placeholder="Search Apple Maps or type a place"
          accessibilityLabel={placeSearchTitle(request)}
          inputRef={inputRef}
        />
        <SheetSection footer={placeSearchFooter(typed, search)}>
          {typed ? (
            <SheetGroup>
              {search.results.map((result, index) => (
                <SheetItem
                  key={listPlaceResultKey(result)}
                  label={result.name}
                  detail={listPlaceResultDetail(result) || undefined}
                  leading={<ListPlaceMark index={index} shown={index === pointed} />}
                  accessibilityState={{ selected: index === pointed }}
                  onPress={() => {
                    Keyboard.dismiss();
                    setPointed(index);
                  }}
                />
              ))}
              {edited ? (
                <SheetItem label={`Use “${typed}”`} detail="Keep it as typed" icon="corner-down-left" onPress={() => pick(listPlaceFromText(typed))} />
              ) : null}
            </SheetGroup>
          ) : null}
        </SheetSection>
        {content && current ? (
          <SheetButton
            label="Remove place"
            variant="destructive"
            onPress={() => {
              save(withoutPlaceBeingChanged(content, request));
              onDone();
            }}
          />
        ) : null}
        {shown ? <View style={{ height: trayHeight }} /> : null}
      </SheetScroll>
      {shown ? (
        <ListPlaceMap
          result={shown}
          near={search.near}
          onUse={() => pick(listPlaceFromResult(shown))}
          onOpen={() => openMaps(listPlaceFromResult(shown))}
          onHeight={setTrayHeight}
        />
      ) : null}
    </View>
  );
}

function placeBeingChanged(content: ListItemContent | null | undefined, { target, index }: ListPlaceSearchTarget) {
  if (target === "where") return content?.place;
  return index === undefined ? undefined : content?.places?.[index];
}

function withPickedPlace(content: ListItemContent, { target, index }: ListPlaceSearchTarget, place: ListPlace): ListItemContent {
  if (target === "where") return withListWhere(content, place);
  return index === undefined ? addListPlace(content, place) : replaceListPlace(content, index, place);
}

function withoutPlaceBeingChanged(content: ListItemContent, { target, index }: ListPlaceSearchTarget): ListItemContent {
  return target === "where" || index === undefined ? withListWhere(content, null) : removeListPlace(content, index);
}

function placeSearchFooter(typed: string, search: ReturnType<typeof useNativeListPlaceSearch>): string {
  if (typed && search.searching && search.results.length === 0) return "Searching Apple Maps…";
  if (typed && search.message) return search.message;
  if (search.results.length > 0) return "Tap a place to see it on the map. Places and maps from Apple Maps.";
  return "Search Apple Maps for a place, or type one of your own.";
}

function placeSearchTitle({ target, index }: ListPlaceSearchTarget): string {
  if (target === "where") return "Where";
  return index === undefined ? "Add a place" : "Change place";
}

const createStyles = (theme: ThemeTokens) =>
  StyleSheet.create({
    body: {
      flex: 1,
      minHeight: 0,
    },
    directions: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      minWidth: 44,
      minHeight: 44,
    },
    // Each icon ringed in the row's own colour, so the two read as a stack.
    stacked: {
      padding: 2,
      borderRadius: 7,
      backgroundColor: theme.colors.muted,
    },
    stackedNext: {
      marginLeft: -9,
    },
    stackedIcon: {
      width: 22,
      height: 22,
    },
    pressed: {
      opacity: 0.7,
    },
    appIcon: {
      width: 40,
      height: 40,
    },
  });
