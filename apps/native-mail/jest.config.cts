const {
  nativeJestModuleNameMapper,
  nativeJestTransformIgnorePatterns,
} = require("../../packages/native-core/jest.shared.cts");
const { REACT_COMPILER_JEST_OPTIONS } = require("../../jest.react-compiler.cts");

module.exports = {
  displayName: "native-mail",
  rootDir: ".",
  testEnvironment: "node",
  setupFiles: ["<rootDir>/../../packages/native-core/jest.setup.ts"],
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  transform: {
    "^.+\\.(js|jsx|ts|tsx|mjs)$": [
      "babel-jest",
      {
        configFile: require.resolve("../../babel.config.cts"),
        ...REACT_COMPILER_JEST_OPTIONS,
      },
    ],
  },
  transformIgnorePatterns: nativeJestTransformIgnorePatterns,
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "mjs", "json", "node"],
  moduleNameMapper: {
    ...nativeJestModuleNameMapper("<rootDir>/../.."),
    "^@workspace/mail-editor/protocol$": "<rootDir>/../../packages/mail-editor/src/protocol.ts",
    "^@workspace/mail-editor/webview-script$": "<rootDir>/../../packages/mail-editor/src/generated/webview-script.ts",
    "^@workspace/mail-reader/protocol$": "<rootDir>/../../packages/mail-reader/src/protocol.ts",
    "^@workspace/mail-reader/webview-script$": "<rootDir>/../../packages/mail-reader/src/generated/webview-script.ts",
    "^@/(.*)$": "<rootDir>/src/$1",
  },
};
