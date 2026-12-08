import { useState } from 'react'
import { cx } from '../lib/utils'

interface Props {
  src?: string
  alt: string
  className?: string
}

/** 海报图：支持懒加载与加载失败占位 */
export default function Poster({ src, alt, className }: Props): JSX.Element {
  const [failed, setFailed] = useState(false)
  const show = src && !failed

  return (
    <div className={cx('relative overflow-hidden bg-gradient-to-br from-ink-800 to-ink-900', className)}>
      {show ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          className="h-full w-full object-cover"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-slate-600">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="3" y="4.5" width="18" height="15" rx="2" />
            <path d="m3.5 16 5-5 4 4 3.5-3.5 4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="px-2 text-center text-[10px] leading-tight text-slate-500">{alt}</span>
        </div>
      )}
    </div>
  )
}
