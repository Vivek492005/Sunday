import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { sharedTest } from '../../vitest.shared.mjs';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  test: sharedTest,
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 3000,
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
