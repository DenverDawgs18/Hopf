import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'client'),
  publicDir: false,
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    target: 'es2022',
    rollupOptions: {
      input: {
        index: path.resolve(import.meta.dirname, 'client/index.html'),
        phone: path.resolve(import.meta.dirname, 'client/phone.html'),
      },
    },
  },
});
