import { defineConfig } from 'vite'

import { foldkit } from '@foldkit/vite-plugin'
import tailwindcss from '@tailwindcss/vite'

/** The Joshflix web server; `pnpm dev` proxies the API and the HLS
 *  streams to it. Override with JOSHFLIX_WEB_SERVER. */
const server = process.env['JOSHFLIX_WEB_SERVER'] ?? 'http://127.0.0.1:8790'

export default defineConfig({
  plugins: [tailwindcss(), foldkit()],
  optimizeDeps: {
    entries: ['src/entry.ts'],
  },
  server: {
    proxy: {
      '/api': { target: server, changeOrigin: true },
      '/hls': { target: server, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    // Effect and Foldkit make one ~540 kB (160 kB gzipped) chunk.
    chunkSizeWarningLimit: 700,
  },
})
