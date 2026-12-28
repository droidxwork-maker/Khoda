import { defineConfig } from 'vite';

export default defineConfig({
  base: '/Khoda/',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
});
