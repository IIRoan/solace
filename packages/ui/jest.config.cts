const path = require("path");
const { createReactDedupeMapper } = require("../../jest.react-dedupe.cts");

const repoRoot = path.join(__dirname, "../..");

module.exports = {
  displayName: "ui",
  rootDir: ".",
  setupFiles: ["<rootDir>/jest.setup.ts"],
  testEnvironment: "node",
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  collectCoverageFrom: [
    "<rootDir>/src/components/calendar/color-utils.ts",
    "<rootDir>/src/hooks/mini-calendar-day-events.ts",
  ],
  coverageDirectory: "<rootDir>/coverage",
  coverageReporters: ["text", "json-summary", "lcov", "html"],
  coverageThreshold: {
    global: {
      statements: 95,
      branches: 85,
      functions: 100,
      lines: 95,
    },
  },
  transform: {
    "^.+\\.(js|jsx|ts|tsx)$": [
      "babel-jest",
      { configFile: require.resolve("../../babel.config.cts") },
    ],
  },
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
  moduleNameMapper: {
    ...createReactDedupeMapper(repoRoot),
    "^\\./solace-mark\\.png$": path.join(repoRoot, "jest.image-mock.cts"),
    "^\\./loading-starlight\\.jpg$": path.join(repoRoot, "jest.starlight-mock.cts"),
    // jsdom tests resolve the "browser" export condition, which is lucide's untransformed ESM build.
    "^lucide-react$": path.join(repoRoot, "node_modules/lucide-react/dist/cjs/lucide-react.js"),
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
};
