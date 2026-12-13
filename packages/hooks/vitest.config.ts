import { defineConfig } from 'vitest/config';
import { sharedTest } from '../../vitest.shared.mjs';

export default defineConfig({
  test: {
    ...sharedTest,
    testTimeout: process.platform === 'win32' ? 30000 : 10000,
    hookTimeout: process.platform === 'win32' ? 30000 : 10000,
  },
});
