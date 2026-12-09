import { createReadStream, statSync } from 'node:fs'
import path from 'node:path'

import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'

const TYPES: Record<string, string> = { '.json': 'application/json', '.webp': 'image/webp', '.bin': 'application/octet-stream' }

/**
 * "Real 3D" (notes N46, local only): serves the output of scripts/make-lgl3d.py from LGL3D_DIR
 * under /lgl3d/ in `npm run dev` and `npm run preview`. Nothing of it goes into the build.
 */
function lgl3d(dir: string | null): Plugin {
  const serve = (server: ViteDevServer | PreviewServer) => {
    if (!dir) return
    server.middlewares.use('/lgl3d', (req, res, next) => {
      const rel = decodeURIComponent((req.url ?? '/').split('?')[0])
      const file = path.resolve(dir, `.${rel}`)
      if (!file.startsWith(dir + path.sep)) {
        res.statusCode = 403
        res.end()
        return
      }
      try {
        const st = statSync(file)
        if (!st.isFile()) return next()
        res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream')
        res.setHeader('Content-Length', String(st.size))
        createReadStream(file).pipe(res)
      } catch {
        res.statusCode = 404
        res.end()
      }
    })
  }
  return { name: 'reach-lgl3d', configureServer: serve, configurePreviewServer: serve }
}

// Build-time config (web/AGENTS.md): VITE_BUILD_SHA is set by CI to the commit SHA,
// VITE_API_BASE to the public API URL once the backend is deployed (S1.5).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  process.env.VITE_BUILD_SHA = env.VITE_BUILD_SHA || 'dev' // also fills %VITE_BUILD_SHA% in index.html
  const apiPort = env.API_PORT || '8000'
  // LGL3D_DIR: folder of the Real 3D data, relative to the repository root (or absolute)
  const lglDir = env.LGL3D_DIR ? path.resolve(process.cwd(), '..', env.LGL3D_DIR) : null
  return {
    plugins: [react(), lgl3d(lglDir)],
    // VITE_LGL3D=1 (deploy.yml, production): the data come from the API's /api/lgl3d/ (N48)
    define: { __LGL3D__: JSON.stringify(Boolean(lglDir) || env.VITE_LGL3D === '1') },
    server: {
      // `npm run dev`: /api goes to the local API from `make up` (compose.yaml), or with
      // API_PROXY to another one, e.g. the production API for real routes and listings
      proxy: {
        '/api': env.API_PROXY
          ? { target: env.API_PROXY, changeOrigin: true }
          : `http://127.0.0.1:${apiPort}`,
      },
    },
  }
})
