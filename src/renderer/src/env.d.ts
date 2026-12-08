import type { LibretvApi } from '../../preload'

declare global {
  interface Window {
    libretv: LibretvApi
  }
}

export {}
