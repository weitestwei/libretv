import { useMemo, useState, type ReactNode } from 'react'
import Icon from '../ui/Icon'
import { cx } from '../../lib/utils'
import { WindowButtons } from './StealthChrome'

const REPORT_TS = `import { fetchJson } from './api'
import { formatCurrency, formatPercent } from '../utils/format'

export interface DepartmentRow {
  department: string
  budget: number
  actual: number
  owner: string
}

const QUARTER = '2026-Q3'

// 汇总季度经营数据，差额 = 实际 - 预算
export async function buildQuarterlyReport(): Promise<DepartmentRow[]> {
  const raw = await fetchJson<DepartmentRow[]>(\`/api/reports/\${QUARTER}\`)
  const rows = raw.map((row) => ({
    ...row,
    variance: row.actual - row.budget,
    rate: row.actual / row.budget
  }))

  const total = rows.reduce(
    (sum, row) => ({
      budget: sum.budget + row.budget,
      actual: sum.actual + row.actual
    }),
    { budget: 0, actual: 0 }
  )

  console.table(rows.map((row) => ({
    ...row,
    budget: formatCurrency(row.budget),
    actual: formatCurrency(row.actual),
    rate: formatPercent(row.rate)
  })))

  if (total.actual > total.budget) {
    console.info(\`Q3 超额完成：\${formatCurrency(total.actual - total.budget)}\`)
  }

  return rows
}`

const API_TS = `const BASE = import.meta.env.VITE_API_BASE ?? '/api'

export async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(\`\${BASE}\${path}\`, {
    ...init,
    headers: { Accept: 'application/json', ...init?.headers },
    credentials: 'include'
  })

  if (!response.ok) {
    throw new Error(\`请求失败：\${response.status}\`)
  }

  return response.json() as Promise<T>
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return fetchJson<T>(path, {
    method: 'POST',
    body: JSON.stringify(body)
  })
}`

const README_MD = `# OA Portal

内部经营数据看板，基于 Vite + React + TypeScript。

## 本地开发

npm install
npm run dev

## 构建

npm run build

## 目录

- src/components  通用组件
- src/services    接口与数据聚合
- src/utils       格式化工具

> 提交前请执行 npm run lint && npm run test`

const TABS = ['report.ts', 'api.ts', 'README.md'] as const
type Tab = (typeof TABS)[number]

const FILES: Record<Tab, string> = {
  'report.ts': REPORT_TS,
  'api.ts': API_TS,
  'README.md': README_MD
}

export default function CodeTemplate({ preview }: { preview: boolean }): JSX.Element {
  const [active, setActive] = useState<Tab>('report.ts')
  const lines = useMemo(() => FILES[active].split('\n'), [active])
  const currentLine = active === 'report.ts' ? 24 : 12

  return (
    <div className="stealth-mono flex h-full w-full flex-col overflow-hidden bg-[#1e1e1e] text-[#cccccc]">
      <TitleBar preview={preview} />

      <div className="flex min-h-0 flex-1">
        <ActivityBar />
        <Explorer active={active} onSelect={setActive} />

        <div className="flex min-w-0 flex-1 flex-col bg-[#1e1e1e]">
          <div className="flex h-[35px] shrink-0 items-stretch border-b border-[#252526] bg-[#252526]">
            {TABS.map((tab) => {
              const selected = tab === active
              return (
                <button
                  key={tab}
                  onClick={() => setActive(tab)}
                  className={cx(
                    'relative flex h-full items-center gap-2 border-r border-[#1e1e1e] px-3 text-[11.5px] transition-colors',
                    selected
                      ? 'bg-[#1e1e1e] text-white'
                      : 'bg-[#2d2d2d] text-[#9d9d9d] hover:bg-[#2a2a2a]'
                  )}
                >
                  {selected && <span className="absolute inset-x-0 top-0 h-[1.5px] bg-[#007acc]" />}
                  <FileGlyph file={tab} />
                  <span>{tab}</span>
                  <span className={cx('text-[12px]', selected ? 'text-[#cccccc]' : 'text-transparent')}>×</span>
                </button>
              )
            })}
            <div className="flex-1 bg-[#252526]" />
            <div className="flex items-center px-2 text-[#858585]">
              <Icon name="more" size={14} />
            </div>
          </div>

          <div className="flex h-[24px] shrink-0 items-center gap-1 border-b border-[#252526] px-3 text-[10.5px] text-[#a0a0a0]">
            <span>src</span>
            <span className="text-[#6b6b6b]">›</span>
            <span>services</span>
            <span className="text-[#6b6b6b]">›</span>
            <span className="text-[#cccccc]">{active}</span>
            <span className="text-[#6b6b6b]">›</span>
            <span className="truncate">
              {active === 'report.ts'
                ? 'buildQuarterlyReport'
                : active === 'api.ts'
                  ? 'fetchJson'
                  : 'OA Portal'}
            </span>
          </div>

          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <div className="min-h-0 flex-1 overflow-auto py-2">
              {lines.map((line, index) => (
                <div
                  key={index}
                  className={cx(
                    'flex min-h-[18px] leading-[18px]',
                    index + 1 === currentLine && active === 'report.ts' ? 'bg-[#282828]' : ''
                  )}
                >
                  <span className="w-[52px] shrink-0 pr-4 text-right text-[10.5px] text-[#858585] select-none">
                    {index + 1}
                  </span>
                  <span className="whitespace-pre pr-8 text-[12px]">
                    {highlight(line)}
                    {index + 1 === currentLine && active === 'report.ts' && (
                      <span className="stealth-caret ml-px inline-block h-[13px] w-[1.5px] translate-y-[2px] bg-[#aeafad]" />
                    )}
                  </span>
                </div>
              ))}
              <div className="h-8" />
            </div>
            <Minimap lines={lines} />
          </div>

          <Terminal />
        </div>
      </div>

      <StatusBar active={active} line={currentLine} />
    </div>
  )
}

function TitleBar({ preview }: { preview: boolean }): JSX.Element {
  return (
    <div
      className={cx(
        'relative flex h-8 shrink-0 items-center bg-[#323233] text-[#cccccc] select-none',
        preview ? '' : 'drag-region'
      )}
    >
      <div className="no-drag flex items-center gap-1 pl-2">
        <span className="flex h-[18px] w-[18px] items-center justify-center rounded-[3px] bg-[#007acc]">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
            <path d="M17 3 6 12l11 9 4-2V5l-4-2Z" fill="white" fillOpacity="0.95" />
            <path d="m7 12 4 3.2L18 7" stroke="#007acc" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <div className="hidden items-center gap-0.5 text-[11.5px] lg:flex">
          {['文件', '编辑', '选择', '查看', '转到', '运行', '终端', '帮助'].map((menu) => (
            <span key={menu} className="rounded px-1.5 py-0.5 hover:bg-white/10">
              {menu}
            </span>
          ))}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 flex justify-center">
        <span className="max-w-[52%] truncate text-[11px] text-[#cccccc]">
          oa-portal - Visual Studio Code
        </span>
      </div>

      <div className="ml-auto flex h-full items-stretch">
        <WindowButtons preview={preview} dark />
      </div>
    </div>
  )
}

function ActivityBar(): JSX.Element {
  const items: Array<{ icon: 'layers' | 'search' | 'link' | 'play' | 'grid'; badge?: string }> = [
    { icon: 'layers' },
    { icon: 'search' },
    { icon: 'link', badge: '2' },
    { icon: 'play' },
    { icon: 'grid' }
  ]
  return (
    <div className="flex w-12 shrink-0 flex-col items-center border-r border-[#252526] bg-[#333333] py-1">
      {items.map((item, index) => (
        <button
          key={item.icon}
          className={cx(
            'relative flex h-11 w-full items-center justify-center transition-colors',
            index === 0 ? 'border-l-2 border-[#007acc] text-white' : 'border-l-2 border-transparent text-[#858585] hover:text-white'
          )}
        >
          <Icon name={item.icon} size={21} strokeWidth={1.5} />
          {item.badge && (
            <span className="absolute bottom-1.5 right-2 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-[#007acc] px-1 text-[8px] font-medium text-white">
              {item.badge}
            </span>
          )}
        </button>
      ))}
      <div className="flex-1" />
      <button className="flex h-11 w-full items-center justify-center text-[#858585] hover:text-white">
        <Icon name="user" size={21} strokeWidth={1.5} />
      </button>
      <button className="flex h-11 w-full items-center justify-center text-[#858585] hover:text-white">
        <Icon name="settings" size={21} strokeWidth={1.5} />
      </button>
    </div>
  )
}

function Explorer({
  active,
  onSelect
}: {
  active: Tab
  onSelect: (tab: Tab) => void
}): JSX.Element {
  return (
    <div className="hidden w-[236px] shrink-0 flex-col border-r border-[#1e1e1e] bg-[#252526] lg:flex">
      <div className="flex h-[35px] shrink-0 items-center justify-between px-4 text-[10.5px] uppercase tracking-wide text-[#bbbbbb]">
        资源管理器
        <Icon name="more" size={14} className="text-[#cccccc]" />
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1 text-[11.5px]">
        <TreeFolder label="OA-PORTAL" depth={0} open>
          <TreeFolder label=".vscode" depth={1}>
            <TreeFile file="settings.json" depth={2} />
          </TreeFolder>
          <TreeFolder label="src" depth={1} open>
            <TreeFolder label="components" depth={2}>
              <TreeFile file="ReportTable.tsx" depth={3} />
              <TreeFile file="FilterBar.tsx" depth={3} />
            </TreeFolder>
            <TreeFolder label="services" depth={2} open>
              <TreeFile file="report.ts" depth={3} active={active === 'report.ts'} onSelect={() => onSelect('report.ts')} />
              <TreeFile file="api.ts" depth={3} active={active === 'api.ts'} onSelect={() => onSelect('api.ts')} />
            </TreeFolder>
            <TreeFolder label="utils" depth={2}>
              <TreeFile file="format.ts" depth={3} />
            </TreeFolder>
            <TreeFile file="App.tsx" depth={2} />
            <TreeFile file="main.tsx" depth={2} />
          </TreeFolder>
          <TreeFile file="package.json" depth={1} />
          <TreeFile file="tsconfig.json" depth={1} />
          <TreeFile file="README.md" depth={1} active={active === 'README.md'} onSelect={() => onSelect('README.md')} />
          <TreeFile file="vite.config.ts" depth={1} />
        </TreeFolder>
      </div>
      <div className="shrink-0 border-t border-[#1e1e1e] px-4 py-2 text-[10.5px] uppercase tracking-wide text-[#bbbbbb]">
        大纲
      </div>
      <div className="h-[92px] shrink-0 px-5 py-1 text-[10.5px] text-[#9d9d9d]">
        <p className="truncate">ƒ buildQuarterlyReport</p>
        <p className="mt-1 truncate pl-4">◇ DepartmentRow</p>
        <p className="mt-1 truncate pl-4">◇ QUARTER</p>
      </div>
    </div>
  )
}

function TreeFolder({
  label,
  depth,
  open = false,
  children
}: {
  label: string
  depth: number
  open?: boolean
  children?: React.ReactNode
}): JSX.Element {
  return (
    <div>
      <div
        className="flex h-[22px] items-center gap-1.5 pr-2 text-[#cccccc] hover:bg-[#2a2d2e]"
        style={{ paddingLeft: 8 + depth * 12 }}
      >
        <span className="w-[10px] text-[8px] text-[#cccccc]">{open ? '▾' : '▸'}</span>
        <span className="text-[#dcb67a]">{open ? '▾' : '▸'}</span>
        <span className="truncate">{label}</span>
      </div>
      {open && children}
    </div>
  )
}

function TreeFile({
  file,
  depth,
  active = false,
  onSelect
}: {
  file: string
  depth: number
  active?: boolean
  onSelect?: () => void
}): JSX.Element {
  return (
    <button
      onClick={onSelect}
      className={cx(
        'flex h-[22px] w-full items-center gap-2 pr-2 text-left',
        active ? 'bg-[#37373d] text-white' : 'text-[#cccccc] hover:bg-[#2a2d2e]'
      )}
      style={{ paddingLeft: 8 + depth * 12 + 16 }}
    >
      <FileGlyph file={file} />
      <span className="truncate">{file}</span>
    </button>
  )
}

function FileGlyph({ file }: { file: string }): JSX.Element {
  if (file.endsWith('.tsx') || file.endsWith('.ts')) {
    return (
      <span className="flex h-[13px] w-[13px] shrink-0 items-center justify-center rounded-[2px] bg-[#3178c6] text-[7px] font-bold text-white">
        TS
      </span>
    )
  }
  if (file.endsWith('.json')) {
    return (
      <span className="flex h-[13px] w-[13px] shrink-0 items-center justify-center rounded-[2px] bg-[#cbcb41] text-[7px] font-bold text-[#1e1e1e]">
        {'{}'}
      </span>
    )
  }
  if (file.endsWith('.md')) {
    return (
      <span className="flex h-[13px] w-[13px] shrink-0 items-center justify-center rounded-[2px] bg-[#519aba] text-[7px] font-bold text-white">
        M
      </span>
    )
  }
  return (
    <span className="flex h-[13px] w-[13px] shrink-0 items-center justify-center rounded-[2px] bg-[#6d8086] text-[7px] font-bold text-white">
      {'<>'}
    </span>
  )
}

const TOKEN_RE =
  /(\/\/[^\n]*|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|\b(?:import|from|export|default|const|let|var|function|return|interface|type|async|await|for|of|if|else|new|throw|try|catch|Promise|number|string|boolean|void|extends|implements|class|public|private|readonly|as)\b|\b[A-Za-z_$][\w$]*(?=\s*\()|(?<=\.)[A-Za-z_$][\w$]*|\b[A-Z][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?\b)/g

function highlight(line: string): ReactNode {
  if (!line) return ' '
  const parts = line.split(TOKEN_RE)
  return parts.map((part, index) => {
    if (!part) return null
    let color = '#d4d4d4'
    if (part.startsWith('//')) color = '#6a9955'
    else if (/^['"`]/.test(part)) color = '#ce9178'
    else if (/^\d/.test(part)) color = '#b5cea8'
    else if (
      /^(import|from|export|default|const|let|var|function|return|interface|type|async|await|for|of|if|else|new|throw|try|catch|Promise|number|string|boolean|void|extends|implements|class|public|private|readonly|as|method|body)$/.test(
        part
      )
    )
      color = '#569cd6'
    else if (/^[A-Z][A-Za-z0-9_]*$/.test(part)) color = '#4ec9b0'
    else if (/^[A-Za-z_$][\w$]*$/.test(part)) color = '#dcdcaa'
    return (
      <span key={index} style={{ color }}>
        {part}
      </span>
    )
  })
}

function Minimap({ lines }: { lines: string[] }): JSX.Element {
  return (
    <div className="relative hidden w-[62px] shrink-0 overflow-hidden border-l border-[#1e1e1e] bg-[#1e1e1e] py-2 xl:block">
      {lines.slice(0, 46).map((line, index) => {
        const width = Math.min(46, 4 + line.trim().length * 1.05)
        const color = line.trim().startsWith('//')
          ? '#6a9955'
          : line.includes('const') || line.includes('function')
            ? '#569cd6'
            : line.includes("'") || line.includes('"')
              ? '#ce9178'
              : '#5a5a5a'
        return (
          <div
            key={index}
            className="mb-[2px] h-[2px] rounded-[1px]"
            style={{ width, marginLeft: 8, background: color, opacity: line.trim() ? 0.85 : 0.18 }}
          />
        )
      })}
      <div className="absolute left-0 top-2 h-[46px] w-full border border-white/20 bg-white/[0.04]" />
    </div>
  )
}

function Terminal(): JSX.Element {
  return (
    <div className="stealth-terminal flex shrink-0 flex-col border-t border-[#2b2b2b] bg-[#1e1e1e]">
      <div className="flex h-[30px] shrink-0 items-center gap-4 border-b border-[#2b2b2b] px-4 text-[10.5px] text-[#9d9d9d]">
        <span className="flex h-full items-center border-b border-transparent">问题 <span className="ml-1 text-[#858585]">0</span></span>
        <span>输出</span>
        <span>调试控制台</span>
        <span className="flex h-full items-center border-b border-[#007acc] text-[#cccccc]">终端</span>
        <div className="flex-1" />
        <span className="text-[#858585]">bash</span>
        <span className="text-[#858585]">+</span>
        <span className="text-[#858585]">⌄</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-2 text-[10.5px] leading-[16px]">
        <p>
          <span className="text-[#569cd6]">PS</span> <span className="text-[#cccccc]">F:\projects\oa-portal&gt;</span>{' '}
          <span className="text-[#dcdcaa]">npm run build</span>
        </p>
        <p className="text-[#858585]">&gt; oa-portal@1.4.2 build</p>
        <p className="text-[#858585]">&gt; tsc -b &amp;&amp; vite build</p>
        <p className="text-[#cccccc]">vite v5.4.11 building for production...</p>
        <p className="text-[#4ec9b0]">✓ 128 modules transformed.</p>
        <p className="text-[#cccccc]">dist/index.html&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;0.48 kB</p>
        <p className="text-[#cccccc]">dist/assets/index-C8x2k1.css&nbsp;&nbsp;28.61 kB</p>
        <p className="text-[#cccccc]">dist/assets/index-D3m9pQ.js&nbsp;&nbsp;242.17 kB</p>
        <p className="text-[#4ec9b0]">✓ built in 3.42s</p>
        <p>
          <span className="text-[#569cd6]">PS</span> <span className="text-[#cccccc]">F:\projects\oa-portal&gt;</span>{' '}
          <span className="stealth-caret inline-block h-[12px] w-[1.5px] translate-y-[2px] bg-[#cccccc]" />
        </p>
      </div>
    </div>
  )
}

function StatusBar({ active, line }: { active: Tab; line: number }): JSX.Element {
  return (
    <div className="flex h-[22px] shrink-0 items-center justify-between bg-[#007acc] px-2 text-[9.5px] text-white">
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-1">
          <Icon name="link" size={11} />
          main*
        </span>
        <span>↻ 0 ↓ 0</span>
        <span className="hidden sm:inline">⊙ 0　⚠ 2</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="hidden sm:inline">
          Ln {line}, Col 18
        </span>
        <span className="hidden md:inline">Spaces: 2</span>
        <span className="hidden md:inline">UTF-8</span>
        <span className="hidden lg:inline">LF</span>
        <span>{active.endsWith('.md') ? 'Markdown' : 'TypeScript'}</span>
        <span>🔔</span>
      </div>
    </div>
  )
}
