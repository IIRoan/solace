import { defineConfig } from "eslint/config";
import expoConfig from "eslint-config-expo/flat.js";
import { createSafeLoggingPlugin } from "@workspace/eslint-config/safe-logging";
import {
  LOG_HASH_FIELD_KEYS,
  LOG_OMIT_FIELD_KEYS,
} from "../calendar-core/src/redaction-policy.ts";

export default defineConfig([
  expoConfig,
  {
    plugins: {
      "safe-logging": createSafeLoggingPlugin({
        omitKeys: LOG_OMIT_FIELD_KEYS,
        hashKeys: LOG_HASH_FIELD_KEYS,
      }),
    },
    rules: {
      "safe-logging/no-raw-error-logging": "error",
      "safe-logging/no-sensitive-log-keys": "error",
      "safe-logging/no-error-string-in-logs": "error",
      "react/no-unescaped-entities": "off",
      // React Compiler rules false-positive on Reanimated shared values and RNGH worklets.
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",
    },
  },
  {
    ignores: ["coverage/**"],
  },
]);
