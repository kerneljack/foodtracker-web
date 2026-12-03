import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { ocrAssets } from './vite-ocr-plugin.ts';

export default defineConfig({
  root: 'src/client',
  plugins: [react(), ocrAssets()],
  build: { outDir: '../../dist/client', emptyOutDir: true },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
});
