import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))
const env = { ...loadEnv('', root, 'OPIDEX_'), ...process.env }

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${env.OPIDEX_ATTESTOR_PORT || 8788}`,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
