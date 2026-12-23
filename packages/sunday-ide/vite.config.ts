import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { sharedTest } from '../../vitest.shared.mjs';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  // vendor/ holds copied third-party packages (language servers, the browser
  // runtime), and dist-installer/ the packaged app with a copy of them; some
  // carry *.spec.ts templates that are not Sunday tests.
  test: { ...sharedTest, exclude: [...sharedTest.exclude, 'vendor/**', 'dist-installer/**'] },
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      // The IDE, and the Sunday Chat window's own page.
      input: {
        main: path.resolve(__dirname, 'index.html'),
        chat: path.resolve(__dirname, 'chat.html'),
      },
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
