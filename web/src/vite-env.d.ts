/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BUILD_SHA?: string
  readonly VITE_API_BASE?: string
  readonly VITE_API_FIXTURES?: string
  readonly VITE_BASEMAP_STYLE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** Set by vite.config.ts: the dev/preview server serves Real 3D data (LGL3D_DIR). */
declare const __LGL3D__: boolean
