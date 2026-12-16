/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BUILD_SHA?: string
  readonly VITE_API_BASE?: string
  readonly VITE_API_FIXTURES?: string
  readonly VITE_INTRO?: string
  readonly VITE_BASEMAP_STYLE?: string
  readonly VITE_LGL3D?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** Set by vite.config.ts: the dev/preview server serves LGL data (LGL3D_DIR). */
declare const __LGL3D__: boolean
