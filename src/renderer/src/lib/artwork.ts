import { useCallback, useState, type SyntheticEvent } from 'react'

export type ArtworkShape = 'landscape' | 'portrait'

/** One measured source: enough to choose the banner layout without re-decoding. */
export interface ArtworkResolution {
  src: string
  shape: ArtworkShape
  failed?: boolean
}

/** Prefer a contained poster panel when the source artwork is distinctly taller than it is wide. */
export function isPortraitArtwork(width: number, height: number): boolean {
  return width > 0 && height > width * 1.12
}

/** A failed source has no usable artwork, so it must not keep a poster panel open. */
export function measureArtwork(src: string, width: number, height: number): ArtworkResolution {
  return { src, shape: isPortraitArtwork(width, height) ? 'portrait' : 'landscape' }
}

/**
 * Keep the previous layout while the next poster is still loading: switching heroes
 * should not collapse the banner to a single column and snap back.
 */
export function artworkShape(resolution: ArtworkResolution | null): ArtworkShape {
  return resolution?.shape ?? 'landscape'
}

export function artworkReady(resolution: ArtworkResolution | null, src: string | null | undefined): boolean {
  return Boolean(src && resolution?.src === src)
}

export function artworkFailed(resolution: ArtworkResolution | null, src: string | null | undefined): boolean {
  return artworkReady(resolution, src) && Boolean(resolution?.failed)
}

export function useArtworkShape(src: string | null | undefined): {
  shape: ArtworkShape
  ready: boolean
  failed: boolean
  onLoad: (event: SyntheticEvent<HTMLImageElement>) => void
  onError: () => void
} {
  const [resolution, setResolution] = useState<ArtworkResolution | null>(null)

  const onLoad = useCallback((event: SyntheticEvent<HTMLImageElement>): void => {
    if (!src) return
    const image = event.currentTarget
    setResolution(measureArtwork(src, image.naturalWidth, image.naturalHeight))
  }, [src])

  const onError = useCallback((): void => {
    if (src) setResolution({ src, shape: 'landscape', failed: true })
  }, [src])

  return {
    shape: artworkShape(resolution),
    ready: artworkReady(resolution, src),
    failed: artworkFailed(resolution, src),
    onLoad,
    onError
  }
}
