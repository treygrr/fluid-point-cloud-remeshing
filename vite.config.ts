import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// With these the workers that bake may share the memory of one model (src/worker/farm.ts). On GitHub Pages public/sw.js
// puts them on.
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }

export default defineConfig({
  plugins: [vue()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: { headers },
  preview: { headers },
})
