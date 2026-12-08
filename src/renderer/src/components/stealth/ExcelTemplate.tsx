import { useMemo, useState } from 'react'
import { cx } from '../../lib/utils'
import OfficeChrome from './StealthChrome'

const COLUMNS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M']
const WIDTHS = [122, 94, 94, 94, 82, 82, 74, 218, 94, 94, 94, 94, 82]
const EXTRA_COLUMNS = COLUMNS.length - 8

const INITIAL_ROWS: string[][] = [
  ['销售一部', '1,280.00', '1,346.20', '66.20', '105.2%', '12.4%', '王磊', '重点客户续约，超额完成'],
  ['销售二部', '1,050.00', '1,012.80', '-37.20', '96.5%', '8.1%', '李娜', '华东区域回款延迟'],
  ['市场部', '320.00', '298.40', '-21.60', '93.3%', '-2.7%', '陈晨', '品牌活动预算结余'],
  ['产品部', '260.00', '271.50', '11.50', '104.4%', '18.2%', '周航', '版本按期交付'],
  ['研发部', '480.00', '502.30', '22.30', '104.6%', '21.7%', '赵敏', '云资源成本优化'],
  ['客服部', '180.00', '176.20', '-3.80', '97.9%', '3.4%', '孙悦', '工单量上升 8%'],
  ['运营部', '210.00', '224.60', '14.60', '107.0%', '9.8%', '吴桐', '会员增长带动收入']
]

const EMPTY_ROWS = Array.from({ length: 9 }, () =>
  Array.from({ length: COLUMNS.length }, () => '')
)

function amount(value: string): number {
  const n = Number(String(value).replace(/[^0-9.-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

function money(value: number): string {
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export default function ExcelTemplate({ preview }: { preview: boolean }): JSX.Element {
  const [rows, setRows] = useState<string[][]>(() => [
    ...INITIAL_ROWS.map((row) => [
      ...row,
      ...Array.from({ length: EXTRA_COLUMNS }, () => '')
    ]),
    ...EMPTY_ROWS.map((row) => [...row])
  ])
  const [selected, setSelected] = useState({ r: 2, c: 2 })

  const updateCell = (r: number, c: number, value: string): void => {
    setRows((current) => {
      if (current[r]?.[c] === value) return current
      const next = current.map((row) => [...row])
      next[r][c] = value
      return next
    })
  }

  const totals = useMemo(() => {
    const data = rows.slice(0, 7)
    const budget = data.reduce((sum, row) => sum + amount(row[1]), 0)
    const actual = data.reduce((sum, row) => sum + amount(row[2]), 0)
    const variance = actual - budget
    return {
      budget,
      actual,
      variance,
      rate: budget > 0 ? `${((actual / budget) * 100).toFixed(1)}%` : '—',
      average: actual / Math.max(1, data.length)
    }
  }, [rows])

  const selectedValue = rows[selected.r]?.[selected.c] ?? ''
  const selectedRowNo = selected.r + 4
  const selectedCol = COLUMNS[selected.c]
  const formula = useMemo(() => {
    if (selected.r >= 7) return selectedValue
    if (selected.c === 3) return `=C${selectedRowNo}-B${selectedRowNo}`
    if (selected.c === 4) return `=C${selectedRowNo}/B${selectedRowNo}`
    return selectedValue
  }, [selected, selectedValue, selectedRowNo])

  return (
    <OfficeChrome
      app="excel"
      title="2026年Q3经营分析 - Excel"
      status="已保存到 OneDrive"
      preview={preview}
    >
      <div className="select-none border-b border-[#d9d9d9] bg-[#f3f3f3]">
        {/* 功能区标签 */}
        <div className="flex h-[25px] items-end gap-0 overflow-hidden px-1 text-[10.5px]">
          <button className="mr-1 flex h-[25px] items-center bg-[#217346] px-3 text-white" tabIndex={-1}>
            文件
          </button>
          {['开始', '插入', '页面布局', '公式', '数据', '审阅', '视图', '帮助'].map((tab, index) => (
            <button
              key={tab}
              tabIndex={-1}
              className={cx(
                'flex h-[25px] shrink-0 items-center border-b-2 px-2.5 transition-colors',
                index === 0
                  ? 'border-[#217346] bg-white text-[#217346]'
                  : 'border-transparent text-[#4b4b4b] hover:bg-white/70'
              )}
            >
              {tab}
            </button>
          ))}
        </div>

        {/* 窄窗口下的紧凑工具栏 */}
        <div className="flex h-9 items-center gap-1 overflow-hidden border-b border-[#e2e2e2] bg-white px-2 text-[10.5px] text-[#444] sm:hidden">
          <span className="rounded px-1.5 py-1 hover:bg-[#e8f3ec]">↶</span>
          <span className="rounded px-1.5 py-1 hover:bg-[#e8f3ec]">↷</span>
          <span className="mx-0.5 h-4 w-px bg-[#e0e0e0]" />
          <span className="font-bold">B</span>
          <span className="italic">I</span>
          <span className="underline">U</span>
          <span className="mx-0.5 h-4 w-px bg-[#e0e0e0]" />
          <span className="rounded px-1.5 py-1 hover:bg-[#e8f3ec]">A</span>
          <span className="rounded px-1.5 py-1 hover:bg-[#e8f3ec]">Σ</span>
          <span className="ml-auto rounded px-1.5 py-1 text-[#217346]">自动求和</span>
        </div>

        {/* 功能区 */}
        <div className="hidden h-[84px] items-stretch overflow-x-auto overflow-y-hidden bg-white px-1 no-scrollbar sm:flex">
          <RibbonGroup label="剪贴板">
            <BigTool label="粘贴" tone="green">
              <ClipboardIcon />
            </BigTool>
            <div className="mt-0.5 grid grid-cols-2 gap-0.5">
              <MiniTool label="剪切">
                <ScissorsIcon />
              </MiniTool>
              <MiniTool label="复制">
                <CopyIcon />
              </MiniTool>
              <MiniTool label="格式刷">
                <BrushIcon />
              </MiniTool>
              <MiniTool label="选择">
                <SelectIcon />
              </MiniTool>
            </div>
          </RibbonGroup>

          <RibbonGroup label="字体">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1">
                <span className="flex h-[20px] w-[92px] items-center justify-between rounded-[2px] border border-[#c8c8c8] bg-white px-1.5 text-[10px] text-[#333]">
                  等线 <span className="text-[8px] text-[#777]">▾</span>
                </span>
                <span className="flex h-[20px] w-[38px] items-center justify-between rounded-[2px] border border-[#c8c8c8] bg-white px-1.5 text-[10px] text-[#333]">
                  11 <span className="text-[8px] text-[#777]">▾</span>
                </span>
              </div>
              <div className="flex items-center gap-0.5">
                {[
                  ['B', 'font-bold'],
                  ['I', 'italic'],
                  ['U', 'underline']
                ].map(([label, cls]) => (
                  <span
                    key={label}
                    className={cx(
                      'flex h-[20px] w-[22px] items-center justify-center rounded-[2px] border border-transparent text-[11px] text-[#333] hover:border-[#b7d7c3] hover:bg-[#e8f3ec]',
                      cls
                    )}
                  >
                    {label}
                  </span>
                ))}
                <span className="mx-0.5 h-[18px] w-px bg-[#e0e0e0]" />
                <span className="flex h-[20px] w-[22px] items-center justify-center rounded-[2px] text-[11px] text-[#333] hover:bg-[#e8f3ec]">A</span>
                <span className="flex h-[20px] w-[22px] items-center justify-center rounded-[2px] text-[11px] text-[#333] hover:bg-[#e8f3ec]">
                  <span className="border-b-2 border-[#c00000] px-0.5 leading-[11px]">A</span>
                </span>
              </div>
            </div>
          </RibbonGroup>

          <RibbonGroup label="对齐方式" className="hidden md:flex">
            <div className="grid grid-cols-4 gap-0.5">
              {['左', '中', '右', '两端'].map((label) => (
                <MiniTool key={label} label={label}>
                  <AlignIcon variant={label} />
                </MiniTool>
              ))}
              {['上', '中', '下', '自动换行'].map((label) => (
                <MiniTool key={label} label={label}>
                  <AlignIcon variant={label} />
                </MiniTool>
              ))}
            </div>
          </RibbonGroup>

          <RibbonGroup label="数字" className="hidden sm:flex">
            <div className="flex flex-col gap-1">
              <span className="flex h-[20px] w-[108px] items-center justify-between rounded-[2px] border border-[#c8c8c8] bg-white px-1.5 text-[10px] text-[#333]">
                常规 <span className="text-[8px] text-[#777]">▾</span>
              </span>
              <div className="flex items-center gap-0.5">
                {['¥', '%', ',', '.0', '.00'].map((label) => (
                  <span
                    key={label}
                    className="flex h-[20px] min-w-[22px] items-center justify-center rounded-[2px] border border-transparent px-1 text-[10px] text-[#333] hover:border-[#b7d7c3] hover:bg-[#e8f3ec]"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>
          </RibbonGroup>

          <RibbonGroup label="样式" className="hidden lg:flex">
            <div className="flex items-start gap-1">
              {[
                ['标题', 'bg-[#217346] text-white'],
                ['汇总', 'bg-[#e2f0d9] text-[#1e5c38]'],
                ['强调', 'bg-[#fff2cc] text-[#7f6000]'],
                ['常规', 'bg-white text-[#333]'],
                ['适中', 'bg-[#ddebf7] text-[#1f4e79]']
              ].map(([label, tone]) => (
                <span key={label} className={cx('flex h-[42px] w-[40px] flex-col items-center justify-center rounded-[2px] border border-[#d0d0d0] text-[8.5px]', tone)}>
                  <span className="text-[9px] font-semibold">Aa</span>
                  {label}
                </span>
              ))}
            </div>
          </RibbonGroup>

          <RibbonGroup label="单元格" className="hidden xl:flex">
            <div className="grid grid-cols-2 gap-0.5">
              {['插入', '删除', '格式', '合并'].map((label) => (
                <MiniTool key={label} label={label}>
                  <CellIcon />
                </MiniTool>
              ))}
            </div>
          </RibbonGroup>

          <RibbonGroup label="编辑" className="hidden xl:flex">
            <div className="flex gap-1">
              {['求和', '填充', '清除', '排序', '筛选', '查找'].map((label) => (
                <MiniTool key={label} label={label}>
                  <span className="text-[13px] text-[#217346]">Σ</span>
                </MiniTool>
              ))}
            </div>
          </RibbonGroup>
        </div>
      </div>

      {/* 公式栏 */}
      <div className="flex h-[27px] shrink-0 items-center border-b border-[#d9d9d9] bg-white">
        <div className="flex h-full w-[78px] shrink-0 items-center border-r border-[#d9d9d9] px-2 text-[10.5px] text-[#333]">
          {selectedCol}
          {selectedRowNo}
          <span className="ml-auto text-[8px] text-[#888]">▾</span>
        </div>
        <div className="flex h-full w-[24px] shrink-0 items-center justify-center border-r border-[#e2e2e2] text-[11px] italic text-[#777]">
          fx
        </div>
        <input
          readOnly
          value={formula}
          className="h-full min-w-0 flex-1 bg-white px-2 text-[10.5px] text-[#222] outline-none"
          aria-label="公式栏"
        />
        <span className="mr-2 text-[8px] text-[#999]">▾</span>
      </div>

      {/* 表格 */}
      <div className="min-h-0 flex-1 overflow-auto bg-[#fafafa]">
        <table className="border-collapse text-[10.5px] text-[#242424]" style={{ minWidth: 1348 }}>
          <colgroup>
            <col style={{ width: 30 }} />
            {WIDTHS.map((width, index) => (
              <col key={index} style={{ width }} />
            ))}
          </colgroup>
          <tbody>
            <tr className="h-[30px]">
              <RowNumber value={1} />
              <td colSpan={COLUMNS.length} className="border border-[#d0d0d0] bg-white px-2 text-[13.5px] font-semibold text-[#1f1f1f]">
                2026 年第三季度经营分析（单位：万元）
              </td>
            </tr>
            <tr className="h-[21px]">
              <RowNumber value={2} />
              <td colSpan={COLUMNS.length} className="border border-[#d0d0d0] bg-white px-2 text-[9.5px] text-[#6b6b6b]">
                统计周期：2026-07-01 至 2026-09-30　制表：财务部　审核：王磊
              </td>
            </tr>
            <tr className="sticky top-0 z-20 h-[23px] bg-[#f3f3f3]">
              <th className="sticky left-0 z-30 border border-[#c8c8c8] bg-[#f3f3f3]">
                <span className="block h-0 w-0 border-b-[7px] border-l-[7px] border-b-[#a6a6a6] border-l-transparent" />
              </th>
              {COLUMNS.map((column, index) => (
                <th
                  key={column}
                  className={cx(
                    'border border-[#c8c8c8] text-center text-[10px] font-normal',
                    selected.c === index ? 'bg-[#d9ead3] font-semibold text-[#1e5c38]' : 'bg-[#f3f3f3] text-[#4b4b4b]'
                  )}
                >
                  {column}
                </th>
              ))}
            </tr>

            {rows.slice(0, 7).map((row, r) => (
              <tr key={r} className="h-[23px] bg-white">
                <RowNumber value={r + 4} selected={selected.r === r} />
                {row.map((value, c) => (
                  <SheetCell
                    key={c}
                    value={value}
                    selected={selected.r === r && selected.c === c}
                    align={c >= 1 && c <= 5 ? 'right' : c === 6 ? 'center' : 'left'}
                    tone={c === 4 ? 'green' : c === 3 ? 'variance' : c === 0 ? 'strong' : undefined}
                    onFocus={() => setSelected({ r, c })}
                    onChange={(next) => updateCell(r, c, next)}
                  />
                ))}
              </tr>
            ))}

            <tr className="h-[24px] bg-[#e2f0d9] font-semibold">
              <RowNumber value={11} />
              <td className="border border-[#c8c8c8] px-1.5 text-[#1e5c38]">合计</td>
              <td className="border border-[#c8c8c8] px-1.5 text-right tabular-nums">{money(totals.budget)}</td>
              <td className="border border-[#c8c8c8] px-1.5 text-right tabular-nums">{money(totals.actual)}</td>
              <td className={cx('border border-[#c8c8c8] px-1.5 text-right tabular-nums', totals.variance >= 0 ? 'text-[#1e5c38]' : 'text-[#b42318]')}>
                {totals.variance >= 0 ? '+' : ''}
                {money(totals.variance)}
              </td>
              <td className="border border-[#c8c8c8] px-1.5 text-right tabular-nums">{totals.rate}</td>
              <td className="border border-[#c8c8c8] px-1.5 text-right tabular-nums">11.2%</td>
              <td className="border border-[#c8c8c8] px-1.5 text-center text-[#5f7a68]">—</td>
              <td className="border border-[#c8c8c8] px-1.5 text-[9.5px] font-normal text-[#5f7a68]">数据截至 2026-09-30，已复核</td>
              {Array.from({ length: EXTRA_COLUMNS }, (_, index) => (
                <td key={`total-extra-${index}`} className="border border-[#c8c8c8] bg-[#e2f0d9]" />
              ))}
            </tr>

            {rows.slice(7).map((row, index) => {
              const r = index + 7
              return (
                <tr key={`empty-${r}`} className="h-[23px] bg-white">
                  <RowNumber value={r + 4} selected={selected.r === r} />
                  {row.map((value, c) => (
                    <SheetCell
                      key={c}
                      value={value}
                      selected={selected.r === r && selected.c === c}
                      onFocus={() => setSelected({ r, c })}
                      onChange={(next) => updateCell(r, c, next)}
                    />
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* 工作表标签 + 状态栏 */}
      <div className="flex h-[27px] shrink-0 items-center border-t border-[#d9d9d9] bg-[#f3f3f3] px-2">
        <div className="flex h-full items-end gap-0.5">
          <span className="flex h-[24px] items-center border-b-2 border-[#217346] bg-white px-3 text-[10px] text-[#217346]">
            汇总
          </span>
          {['1月', '2月', '3月'].map((sheet) => (
            <span key={sheet} className="flex h-[24px] items-center px-3 text-[10px] text-[#666]">
              {sheet}
            </span>
          ))}
          <span className="ml-1 flex h-[20px] w-[20px] items-center justify-center rounded-full text-[14px] text-[#666]">
            +
          </span>
        </div>
        <div className="min-w-0 flex-1" />
        <span className="hidden text-[9px] text-[#666] md:inline">
          平均值: {money(totals.average)}　　计数: 7　　求和: {money(totals.actual)}
        </span>
        <span className="ml-2 hidden text-[9px] text-[#666] sm:inline">就绪</span>
        <span className="ml-2 text-[9px] text-[#666]">100%</span>
        <span className="ml-1 hidden h-[3px] w-[64px] rounded-full bg-[#d0d0d0] sm:block">
          <span className="block h-full w-[62%] rounded-full bg-[#217346]" />
        </span>
      </div>
    </OfficeChrome>
  )
}

function RibbonGroup({
  label,
  children,
  className
}: {
  label: string
  children: React.ReactNode
  className?: string
}): JSX.Element {
  return (
    <div className={cx('flex shrink-0 flex-col justify-between border-r border-[#e3e3e3] px-2 pb-0.5 pt-1', className)}>
      <div className="flex items-start gap-1">{children}</div>
      <div className="text-center text-[8.5px] text-[#7a7a7a]">{label}</div>
    </div>
  )
}

function BigTool({
  label,
  children,
  tone = 'plain'
}: {
  label: string
  children: React.ReactNode
  tone?: 'plain' | 'green'
}): JSX.Element {
  return (
    <span
      className={cx(
        'flex h-[52px] w-[44px] flex-col items-center justify-end gap-1 rounded-[2px] pb-1 text-[8.5px]',
        tone === 'green' ? 'bg-[#e8f3ec] text-[#217346]' : 'text-[#444] hover:bg-[#e8f3ec]'
      )}
    >
      {children}
      {label}
    </span>
  )
}

function MiniTool({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <span className="flex h-[24px] w-[34px] flex-col items-center justify-center rounded-[2px] text-[8px] text-[#555] hover:bg-[#e8f3ec]">
      <span className="flex h-[15px] items-center justify-center">{children}</span>
      <span className="max-w-[34px] truncate">{label}</span>
    </span>
  )
}

function RowNumber({ value, selected = false }: { value: number; selected?: boolean }): JSX.Element {
  return (
    <td
      className={cx(
        'sticky left-0 z-10 border border-[#c8c8c8] text-center text-[9px]',
        selected ? 'bg-[#d9ead3] font-semibold text-[#1e5c38]' : 'bg-[#f3f3f3] text-[#6b6b6b]'
      )}
    >
      {value}
    </td>
  )
}

function SheetCell({
  value,
  selected,
  align = 'left',
  tone,
  onFocus,
  onChange
}: {
  value: string
  selected: boolean
  align?: 'left' | 'right' | 'center'
  tone?: 'green' | 'variance' | 'strong'
  onFocus: () => void
  onChange: (value: string) => void
}): JSX.Element {
  const negative = tone === 'variance' && value.trim().startsWith('-')
  return (
    <td
      className={cx(
        'relative border border-[#d0d0d0] px-1.5 outline-none',
        align === 'right' ? 'text-right tabular-nums' : align === 'center' ? 'text-center' : 'text-left',
        tone === 'green' && 'text-[#1e5c38]',
        negative && 'text-[#b42318]',
        tone === 'strong' && 'font-medium',
        selected && 'z-10 bg-[#f7fbf8]'
      )}
      style={selected ? { boxShadow: 'inset 0 0 0 2px #217346' } : undefined}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      onFocus={onFocus}
      onInput={(event) => onChange(event.currentTarget.textContent ?? '')}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
    >
      {value}
      {selected && <span className="absolute -bottom-[2px] -right-[2px] h-[5px] w-[5px] bg-[#217346]" />}
    </td>
  )
}

function ClipboardIcon(): JSX.Element {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="6" y="5" width="12" height="16" rx="1.5" />
      <rect x="9" y="3" width="6" height="4" rx="1" fill="#e8f3ec" />
      <path d="M9 10h6M9 14h6M9 18h4" strokeLinecap="round" />
    </svg>
  )
}

function ScissorsIcon(): JSX.Element {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <circle cx="6" cy="7" r="2.2" />
      <circle cx="6" cy="17" r="2.2" />
      <path d="M8 8.5 18 18M8 15.5 18 6" strokeLinecap="round" />
    </svg>
  )
}

function CopyIcon(): JSX.Element {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <rect x="8" y="8" width="11" height="11" rx="1.5" />
      <path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15" strokeLinecap="round" />
    </svg>
  )
}

function BrushIcon(): JSX.Element {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <path d="M14 4h6v6l-8 8-6-6 8-8Z" strokeLinejoin="round" />
      <path d="m8 16-3 4" strokeLinecap="round" />
    </svg>
  )
}

function SelectIcon(): JSX.Element {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <path d="M5 5h3M11 5h2M16 5h3M19 8v3M19 14v2M19 19h-3M13 19h-2M6 19H5v-3M5 12V9" strokeLinecap="round" />
    </svg>
  )
}

function AlignIcon({ variant }: { variant: string }): JSX.Element {
  const lines = variant === '中' || variant === '上' ? [7, 11, 15] : [6, 10, 14]
  const offset = variant === '右' || variant === '下' ? 2 : 0
  return (
    <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
      {lines.map((y) => (
        <line key={y} x1={2 + offset} y1={y} x2={16} y2={y} strokeLinecap="round" />
      ))}
    </svg>
  )
}

function CellIcon(): JSX.Element {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <rect x="4" y="4" width="16" height="16" rx="1.5" />
      <path d="M4 12h16M12 4v16" />
    </svg>
  )
}
