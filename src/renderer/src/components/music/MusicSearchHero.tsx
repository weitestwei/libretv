import { useEffect, useRef, type FormEvent } from 'react'
import Icon from '../ui/Icon'
import { cx } from '../../lib/utils'

interface Props {
  value: string
  onChange: (value: string) => void
  onSubmit?: () => void
  suggestions?: readonly string[]
  onPickSuggestion?: (value: string) => void
  placeholder?: string
  inputRef?: React.RefObject<HTMLInputElement>
  compact?: boolean
}

export default function MusicSearchHero({
  value,
  onChange,
  onSubmit,
  suggestions,
  onPickSuggestion,
  placeholder = '搜歌名、歌手或曲风…',
  inputRef,
  compact = false
}: Props): JSX.Element {
  const localRef = useRef<HTMLInputElement>(null)
  const ref = inputRef ?? localRef

  useEffect(() => {
    if (inputRef) return
    // 外部未传 ref 时不主动聚焦（由页面 focus query 控制）
  }, [inputRef])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    onSubmit?.()
  }

  return (
    <div className="w-full">
      <form
        onSubmit={submit}
        className={cx('studio-search', !compact && 'min-h-[56px]')}
        style={compact ? { minHeight: 44 } : undefined}
      >
        <Icon name="search" size={18} className="shrink-0 text-sky-300/80" />
        <input
          ref={ref}
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label="多源音乐搜索关键词"
          data-app-search="music"
          autoComplete="off"
        />
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange('')
              ref.current?.focus()
            }}
            aria-label="清空搜索"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <Icon name="close" size={14} />
          </button>
        )}
        <button type="submit" className="studio-search-btn">
          <span className="hidden sm:inline">聚合搜索</span>
          <span className="sm:hidden">搜索</span>
        </button>
      </form>
      {suggestions && suggestions.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11.5px] text-slate-500">大家都在搜</span>
          {suggestions.map((item) => (
            <button
              key={item}
              type="button"
              className="studio-chip"
              onClick={() => onPickSuggestion?.(item)}
            >
              {item}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
