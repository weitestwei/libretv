import { useEffect, useState } from 'react'
import { assetUrl, cachedAssetUrl } from './storage'

/** 把 IndexedDB 中的封面 Blob 解析成可渲染的 Object URL */
export function useAssetUrl(key?: string): string | undefined {
  const [url, setUrl] = useState<string | undefined>(() => cachedAssetUrl(key))

  useEffect(() => {
    if (!key) {
      setUrl(undefined)
      return
    }
    const cached = cachedAssetUrl(key)
    if (cached) {
      setUrl(cached)
      return
    }
    let disposed = false
    void assetUrl(key).then((value) => {
      if (!disposed) setUrl(value ?? undefined)
    })
    return () => {
      disposed = true
    }
  }, [key])

  return url
}
