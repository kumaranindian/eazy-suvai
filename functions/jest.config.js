/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: "node",
  // test/: eval graders (unit-tested here; the evals themselves need a key: npm run eval).
  roots: ["<rootDir>/src", "<rootDir>/test"],
  testMatch: ["**/*.test.ts"],
  // Emulator tests (*.emu.test.ts) run with `npm run test:emulators`.
  testPathIgnorePatterns: ["/node_modules/", "[.]emu[.]test[.]ts$"],
  clearMocks: true,
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.eval.json" }],
    // jose (used by firebase-admin) ships ESM only; transpile it for Jest.
    "^.+[\\\\/]node_modules[\\\\/]jose[\\\\/].+\\.js$": [
      "ts-jest",
      { tsconfig: { allowJs: true, module: "commonjs" }, diagnostics: false },
    ],
  },
  transformIgnorePatterns: ["[\\\\/]node_modules[\\\\/](?!jose[\\\\/])"],
};
