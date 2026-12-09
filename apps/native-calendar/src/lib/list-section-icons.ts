import type { Feather } from "@expo/vector-icons";
import type { ListSectionIcon, ListStage } from "@workspace/calendar-core";

export const LIST_STAGE_FEATHER: Record<ListStage, keyof typeof Feather.glyphMap> = {
  idea: "zap",
  next: "inbox",
  doing: "play",
  hold: "pause",
  done: "check-circle",
};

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
