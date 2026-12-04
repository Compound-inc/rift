/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_EMBEDDING?: string
  readonly ENABLE_EMBEDDING?: string
  readonly VITE_ENABLE_ORGANIZATION_PROVIDER_KEYS?: string
  readonly ENABLE_ORGANIZATION_PROVIDER_KEYS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
