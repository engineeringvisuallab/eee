import { defineConfig } from 'vite';

// GitHub Pages serves the site from /<repo>/ ; set BASE in the workflow (defaults to relative paths)
export default defineConfig({
  base: process.env.BASE ?? './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
