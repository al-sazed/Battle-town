import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs so the built game can be served from any folder.
  base: './',
  build: {
    target: 'es2022',
    assetsInlineLimit: 4096,
  },
});
