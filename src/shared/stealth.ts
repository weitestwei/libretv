import type { StealthTemplate } from './types'

export interface StealthTemplateMeta {
  id: StealthTemplate
  name: string
  shortName: string
  description: string
  /** 伪装时写入窗口标题（任务栏 / Alt-Tab） */
  windowTitle: string
  /** 切换瞬间盖住画面的底色 */
  cover: string
  theme: 'light' | 'dark'
}

export const STEALTH_TEMPLATES: StealthTemplateMeta[] = [
  {
    id: 'excel',
    name: 'Excel 经营报表',
    shortName: 'Excel',
    description: '功能区 + 可编辑单元格，最通用的办公伪装',
    windowTitle: '2026年Q3经营分析 - Excel',
    cover: '#f3f3f3',
    theme: 'light'
  },
  {
    id: 'code',
    name: 'VS Code 编辑器',
    shortName: 'VS Code',
    description: '深色编辑器 + 终端构建日志，适合开发者',
    windowTitle: 'oa-portal - Visual Studio Code',
    cover: '#1e1e1e',
    theme: 'dark'
  },
  {
    id: 'mail',
    name: 'Outlook 邮件',
    shortName: 'Outlook',
    description: '三栏邮件工作台，适合行政与沟通场景',
    windowTitle: '收件箱 - Outlook',
    cover: '#f3f3f3',
    theme: 'light'
  },
  {
    id: 'doc',
    name: 'Word 工作总结',
    shortName: 'Word',
    description: 'A4 文档 + 项目汇报表格，适合写材料',
    windowTitle: '2026年Q3部门工作总结 - Word',
    cover: '#e6e6e6',
    theme: 'light'
  }
]

export const STEALTH_TEMPLATE_MAP: Record<StealthTemplate, StealthTemplateMeta> = Object.fromEntries(
  STEALTH_TEMPLATES.map((item) => [item.id, item])
) as Record<StealthTemplate, StealthTemplateMeta>

export const DEFAULT_STEALTH_TEMPLATE: StealthTemplate = 'excel'
