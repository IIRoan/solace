import { defineConfig } from "eslint/config";
import expoConfig from "eslint-config-expo/flat.js";

export default defineConfig([
  expoConfig,
  {
    files: ["scripts/**/*.ts"],
    languageOptions: {
      globals: {
        Bun: "readonly",
      },
    },
  },
  {
    rules: {
      "react/no-unescaped-entities": "off",
      // Expo's React Compiler rules flag Reanimated shared values and RNGH worklets.
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",
    },
  },
  {
    ignores: [".expo/**", "coverage/**", "dist/**"],
  },
]);
