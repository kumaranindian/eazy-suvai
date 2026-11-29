/**
 * Evals (M14): `npm run eval`. They call the real Claude API with
 * ANTHROPIC_API_KEY from the shell and are skipped without it. Never part
 * of `npm test` or CI. Results: test/evals/results/ (git-ignored).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const base = require("./jest.config");

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  roots: ["<rootDir>/test/evals"],
  testMatch: ["**/*.eval.ts"],
  testPathIgnorePatterns: ["/node_modules/"],
  testTimeout: 15 * 60 * 1000,
  maxWorkers: 1,
  transform: { ...base.transform, "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.eval.json" }] },
};
