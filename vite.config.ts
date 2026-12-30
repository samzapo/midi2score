import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  define: {
    __APP_BUILD_ID__: JSON.stringify(new Date().toISOString().slice(0, 19) + 'Z'),
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1800,
  },
});
