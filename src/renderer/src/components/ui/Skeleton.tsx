import { cx } from '../../lib/utils'

export function Skeleton({ className }: { className?: string }): JSX.Element {
  return <div className={cx('skeleton', className)} />
}

export function PosterSkeleton({ count = 6, className }: { count?: number; className?: string }): JSX.Element {
  return (
    <div className={cx('grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-3.5 mobile-grid', className)}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i}>
          <Skeleton className="aspect-[2/3] w-full rounded-xl" />
          <Skeleton className="mt-2 h-3 w-4/5" />
          <Skeleton className="mt-1.5 h-2.5 w-1/2" />
        </div>
      ))}
    </div>
  )
}

export function RowSkeleton({ count = 7 }: { count?: number }): JSX.Element {
  return (
    <div className="flex gap-3 overflow-hidden">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="w-[124px] shrink-0">
          <Skeleton className="aspect-[2/3] w-full rounded-xl" />
          <Skeleton className="mt-2 h-3 w-4/5" />
        </div>
      ))}
    </div>
  )
}

export function CardSkeleton({ count = 4 }: { count?: number }): JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} className="h-16 w-full rounded-xl" />
      ))}
    </div>
  )
}
