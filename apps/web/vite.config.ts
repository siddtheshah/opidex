import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))
const env = { ...loadEnv('', root, 'OPIDEX_'), ...process.env }

// The email proof uses several threads, which browsers allow only on pages with these headers.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  plugins: [react()],
  // These find their WebAssembly files relative to their own location, so they cannot be bundled ahead of time.
  optimizeDeps: { exclude: ['@aztec/bb.js', '@noir-lang/noir_js', '@noir-lang/acvm_js', '@noir-lang/noirc_abi'] },
  build: { target: 'esnext' },
  worker: { format: 'es' },
  preview: { headers },
  server: {
    headers,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${env.OPIDEX_ATTESTOR_PORT || 8788}`,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
      '/mail': {
        target: `http://127.0.0.1:${env.OPIDEX_MAIL_PORT || 8789}`,
        rewrite: (path) => path.replace(/^\/mail/, ''),
      },
    },
  },
})
