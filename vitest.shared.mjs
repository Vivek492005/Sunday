// Test settings every package shares.
// Vitest 4+ changed two defaults these suites were written against:
// it stopped excluding dist/ (so compiled *.test.js copies ran too) and it
// started clearing mock call history between tests. Both are restored here.
export const sharedTest = {
  exclude: ['**/node_modules/**', '**/.git/**', '**/dist/**'],
  clearMocks: false,
};
