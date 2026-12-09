import {
  configureReanimatedLogger,
  ReanimatedLogLevel,
} from "react-native-reanimated";

// Gorhom passes web-only dependency arrays and reads layout during render, so Reanimated warnings are noise we cannot fix.
configureReanimatedLogger({ level: ReanimatedLogLevel.error, strict: false });
