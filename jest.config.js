/** Three Jest projects: fast unit tests, CDK template tests, and integration tests against a deployed stack. */
const base = { preset: "ts-jest", testEnvironment: "node" };

module.exports = {
  projects: [
    { ...base, displayName: "unit", testMatch: ["<rootDir>/test/unit/**/*.test.ts"] },
    { ...base, displayName: "infra", testMatch: ["<rootDir>/test/infra/**/*.test.ts"] },
    { ...base, displayName: "integration", testMatch: ["<rootDir>/test/integration/**/*.test.ts"] },
  ],
};
