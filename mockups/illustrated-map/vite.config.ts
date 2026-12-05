import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

// Mockup dev server (README.md). /api goes to the local API of `make up`, like web/.
// fs.allow lets the mockup reuse web/src/geo/laea.ts and the self-hosted fonts in web/public.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    server: {
      port: Number(env.MOCKUP_PORT || 5180),
      fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] },
      proxy: { '/api': `http://127.0.0.1:${env.API_PORT || '8000'}` },
    },
  }
})
