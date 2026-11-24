import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The Go binary embeds dist/, so `go run .` needs no node. `npm run dev`
// serves the page with hot reload and sends /api to a dejadiff running on
// DEJADIFF (127.0.0.1:7777 by default).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: {
    port: 5173,
    proxy: { '/api': { target: `http://${process.env.DEJADIFF || '127.0.0.1:7777'}` } },
  },
});
