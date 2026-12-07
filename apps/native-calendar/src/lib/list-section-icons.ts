import type { Feather } from "@expo/vector-icons";
import type { ListSectionIcon } from "@workspace/calendar-core";

/** Feather has no game controller, chef's hat, mountain or plane, so those take its nearest icon. */
export const LIST_SECTION_FEATHER: Record<ListSectionIcon, keyof typeof Feather.glyphMap> = {
  heart: "heart",
  tv: "tv",
  gamepad: "play-circle",
  "chef-hat": "coffee",
  film: "film",
  music: "music",
  book: "book-open",
  headphones: "headphones",
  "map-pin": "map-pin",
  compass: "compass",
  mountain: "triangle",
  plane: "send",
  sun: "sun",
  umbrella: "umbrella",
  camera: "camera",
  globe: "globe",
  gift: "gift",
  star: "star",
  smile: "smile",
  users: "users",
  home: "home",
  "shopping-bag": "shopping-bag",
  zap: "zap",
  award: "award",
};
