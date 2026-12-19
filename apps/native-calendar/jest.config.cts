const {
  nativeJestModuleNameMapper,
  nativeJestTransformIgnorePatterns,
} = require("../../packages/native-core/jest.shared.cts");

module.exports = {
  displayName: "native-calendar",
  rootDir: ".",
  testEnvironment: "node",
  setupFiles: ["<rootDir>/../../packages/native-core/jest.setup.ts"],
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  transform: {
    "^.+\\.(js|jsx|ts|tsx|mjs)$": [
      "babel-jest",
      { configFile: require.resolve("../../babel.config.cts") },
    ],
  },
  transformIgnorePatterns: nativeJestTransformIgnorePatterns,
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "mjs", "json", "node"],
  moduleNameMapper: {
    ...nativeJestModuleNameMapper("<rootDir>/../.."),
    "^@/(.*)$": "<rootDir>/src/$1",
  },
};
