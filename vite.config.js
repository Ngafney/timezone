import { defineConfig } from 'vite';

// `base: './'` lets the built site be served from any sub-path (e.g. GitHub Pages).
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 1500 },
});
