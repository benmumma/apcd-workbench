import { defineConfig } from 'vite';

// base './' so the built page works from GitHub Pages, any sub-folder, or a
// double-clicked dist/index.html served by `npm run preview`.
export default defineConfig({ base: './', build: { target: 'es2022' } });
