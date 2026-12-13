import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { sharedTest } from '../../vitest.shared.mjs';

// The bundle is served by the sunday-agent extension inside a VS Code webview.
// `base: './'` keeps asset URLs relative so ManagerViewProvider can rewrite
// them to webview URIs and inject the CSP nonce. Mirrors @sunday/ui-chat.
export default defineConfig({
  plugins: [react()],
  test: sharedTest,
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
