import Icon from '../ui/Icon'
import { cx } from '../../lib/utils'
import OfficeChrome from './StealthChrome'

const PROJECTS = [
  ['OA 协同平台 2.0', '周航', '已上线', '100%'],
  ['数据看板重构', '赵敏', '联调中', '82%'],
  ['移动端审批流', '孙悦', '开发中', '65%'],
  ['权限中心升级', '吴桐', '需求评审', '30%']
]

export default function DocTemplate({ preview }: { preview: boolean }): JSX.Element {
  return (
    <OfficeChrome
      app="word"
      title="2026年Q3部门工作总结 - Word"
      status="已保存到 OneDrive"
      preview={preview}
    >
      {/* 功能区标签 */}
      <div className="select-none border-b border-[#d9d9d9] bg-[#f3f3f3]">
        <div className="flex h-[25px] items-end overflow-hidden px-1 text-[10.5px]">
          <button className="mr-1 flex h-[25px] items-center bg-[#2b579a] px-3 text-white" tabIndex={-1}>
            文件
          </button>
          {['开始', '插入', '设计', '布局', '引用', '邮件', '审阅', '视图', '帮助'].map((tab, index) => (
            <button
              key={tab}
              tabIndex={-1}
              className={cx(
                'flex h-[25px] shrink-0 items-center border-b-2 px-2.5',
                index === 0
                  ? 'border-[#2b579a] bg-white text-[#2b579a]'
                  : 'border-transparent text-[#4b4b4b] hover:bg-white/70'
              )}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="hidden h-[84px] items-stretch overflow-hidden bg-white px-1 sm:flex">
          <Group label="剪贴板">
            <BigTool label="粘贴" tone="blue">
              <Icon name="layers" size={20} />
            </BigTool>
            <div className="mt-0.5 grid grid-cols-2 gap-0.5">
              <MiniTool label="剪切">
                <Icon name="edit" size={13} />
              </MiniTool>
              <MiniTool label="复制">
                <Icon name="grid" size={13} />
              </MiniTool>
              <MiniTool label="格式刷">
                <Icon name="refresh" size={13} />
              </MiniTool>
              <MiniTool label="选择">
                <Icon name="check" size={13} />
              </MiniTool>
            </div>
          </Group>

          <Group label="字体">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1">
                <span className="flex h-[20px] w-[92px] items-center justify-between rounded-[2px] border border-[#c8c8c8] bg-white px-1.5 text-[10px] text-[#333]">
                  等线 <span className="text-[8px] text-[#777]">▾</span>
                </span>
                <span className="flex h-[20px] w-[38px] items-center justify-between rounded-[2px] border border-[#c8c8c8] bg-white px-1.5 text-[10px] text-[#333]">
                  12 <span className="text-[8px] text-[#777]">▾</span>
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
                      'flex h-[20px] w-[22px] items-center justify-center rounded-[2px] border border-transparent text-[11px] text-[#333] hover:border-[#b4c6e7] hover:bg-[#e8f0fb]',
                      cls
                    )}
                  >
                    {label}
                  </span>
                ))}
                <span className="mx-0.5 h-[18px] w-px bg-[#e0e0e0]" />
                <span className="flex h-[20px] w-[22px] items-center justify-center rounded-[2px] text-[11px] text-[#333] hover:bg-[#e8f0fb]">A</span>
                <span className="flex h-[20px] w-[22px] items-center justify-center rounded-[2px] text-[11px] text-[#333] hover:bg-[#e8f0fb]">
                  <span className="border-b-2 border-[#2b579a] px-0.5 leading-[11px]">A</span>
                </span>
              </div>
            </div>
          </Group>

          <Group label="段落" className="hidden md:flex">
            <div className="grid grid-cols-4 gap-0.5">
              {['项目符号', '编号', '左对齐', '居中', '右对齐', '两端', '行距', '缩进'].map((label) => (
                <MiniTool key={label} label={label}>
                  <span className="flex flex-col gap-[2px]">
                    <span className="block h-[1.5px] w-[11px] bg-current" />
                    <span className="block h-[1.5px] w-[11px] bg-current" />
                    <span className="block h-[1.5px] w-[7px] bg-current" />
                  </span>
                </MiniTool>
              ))}
            </div>
          </Group>

          <Group label="样式" className="hidden lg:flex">
            <div className="flex items-start gap-1">
              {[
                ['标题 1', 'text-[13px] font-semibold'],
                ['标题 2', 'text-[11px] font-semibold'],
                ['正文', 'text-[10px]'],
                ['强调', 'text-[10px] italic text-[#2b579a]']
              ].map(([label, cls]) => (
                <span
                  key={label}
                  className={cx(
                    'flex h-[42px] w-[48px] flex-col items-center justify-center gap-1 rounded-[2px] border border-[#d0d0d0] bg-white text-[8.5px] text-[#444]',
                    cls
                  )}
                >
                  Aa
                  <span className="text-[7.5px] font-normal text-[#777]">{label}</span>
                </span>
              ))}
            </div>
          </Group>

          <Group label="编辑" className="hidden xl:flex">
            <div className="flex gap-1">
              <MiniTool label="查找">
                <Icon name="search" size={13} />
              </MiniTool>
              <MiniTool label="替换">
                <Icon name="refresh" size={13} />
              </MiniTool>
              <MiniTool label="选择">
                <Icon name="check" size={13} />
              </MiniTool>
            </div>
          </Group>
        </div>

        <div className="flex h-10 items-center gap-3 border-b border-[#e2e2e2] bg-white px-3 text-[11px] text-[#2b579a] sm:hidden">
          <span className="rounded px-1.5 py-1 hover:bg-[#e8f0fb]">撤销</span>
          <span className="rounded px-1.5 py-1 hover:bg-[#e8f0fb]">重做</span>
          <span className="h-4 w-px bg-[#e0e0e0]" />
          <span className="font-bold">B</span>
          <span className="italic">I</span>
          <span className="underline">U</span>
          <span className="ml-auto flex items-center gap-1 text-[10px] text-[#666]">
            <Icon name="eye" size={12} /> 审阅
          </span>
        </div>
      </div>

      {/* 文档工作区 */}
      <div className="relative min-h-0 flex-1 overflow-auto bg-[#e6e6e6] px-4 py-5 sm:px-10 sm:py-8">
        <div className="stealth-doc relative mx-auto w-full max-w-[740px] bg-white px-5 py-8 shadow-[0_2px_14px_rgba(0,0,0,0.18)] sm:px-14 sm:py-12">
          <div className="mb-6 flex items-center justify-between border-b border-[#e8e8e8] pb-2 text-[9px] text-[#999]">
            <span>产品研发部 · 内部资料</span>
            <span>2026-10-19</span>
          </div>

          <h1 className="text-center text-[20px] font-semibold tracking-tight text-[#1a1a1a] sm:text-[23px]">
            2026 年第三季度部门工作总结
          </h1>
          <p className="mt-2 text-center text-[10.5px] text-[#777]">产品研发部　2026 年 10 月</p>

          <div className="mt-6 h-px bg-[#d9d9d9]" />

          <h2 className="mt-5 text-[14px] font-semibold text-[#1a1a1a]">一、季度工作概述</h2>
          <p className="mt-2 text-[11.5px] leading-[2] text-[#333]">
            2026 年第三季度，产品研发部围绕年度目标，完成 OA 协同平台 2.0 的核心模块交付，累计上线
            14 个需求、修复 63 个缺陷，版本按期交付率 100%。团队同步推进数据看板重构与移动端审批流，
            整体进度符合预期。
          </p>

          <h2 className="mt-4 text-[14px] font-semibold text-[#1a1a1a]">二、重点项目进展</h2>
          <table className="mt-2 w-full border-collapse text-[10.5px]">
            <thead>
              <tr className="bg-[#f2f5fa] text-[#2b579a]">
                <th className="border border-[#c9d3e3] px-2 py-1.5 text-left font-semibold">项目</th>
                <th className="border border-[#c9d3e3] px-2 py-1.5 text-left font-semibold">负责人</th>
                <th className="border border-[#c9d3e3] px-2 py-1.5 text-left font-semibold">状态</th>
                <th className="border border-[#c9d3e3] px-2 py-1.5 text-right font-semibold">进度</th>
              </tr>
            </thead>
            <tbody>
              {PROJECTS.map(([project, owner, status, progress]) => (
                <tr key={project} className="text-[#333]">
                  <td className="border border-[#d9e0ea] px-2 py-1.5">{project}</td>
                  <td className="border border-[#d9e0ea] px-2 py-1.5">{owner}</td>
                  <td className="border border-[#d9e0ea] px-2 py-1.5">{status}</td>
                  <td className="border border-[#d9e0ea] px-2 py-1.5 text-right tabular-nums">{progress}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2 className="mt-4 text-[14px] font-semibold text-[#1a1a1a]">三、存在的问题</h2>
          <ul className="mt-2 space-y-1 text-[11.5px] leading-[1.9] text-[#333]">
            <li className="flex gap-2">
              <span className="mt-[7px] h-[4px] w-[4px] shrink-0 rounded-full bg-[#2b579a]" />
              部分需求变更缺少书面记录，导致联调阶段出现返工；
            </li>
            <li className="flex gap-2">
              <span className="mt-[7px] h-[4px] w-[4px] shrink-0 rounded-full bg-[#2b579a]" />
              测试环境资源紧张，自动化用例覆盖率仍需提升；
            </li>
            <li className="flex gap-2">
              <span className="mt-[7px] h-[4px] w-[4px] shrink-0 rounded-full bg-[#2b579a]" />
              跨部门接口口径不统一，需要在 Q4 建立固定评审机制。
            </li>
          </ul>

          <h2 className="mt-4 text-[14px] font-semibold text-[#1a1a1a]">四、下季度计划</h2>
          <ol className="mt-2 space-y-1 text-[11.5px] leading-[1.9] text-[#333]">
            <li>1. 完成数据看板重构并灰度上线；</li>
            <li>2. 推进移动端审批流全量覆盖；</li>
            <li>3. 将自动化测试覆盖率提升至 70%；</li>
            <li>4. 建立需求变更与接口评审的周例会机制。</li>
          </ol>

          <p className="mt-6 text-[11.5px] leading-[2] text-[#333]">
            以上为产品研发部 Q3 工作总结，请领导审阅。
            <span className="stealth-caret ml-0.5 inline-block h-[13px] w-[1.5px] translate-y-[2px] bg-[#333]" />
          </p>

          <div className="mt-8 flex justify-end text-[11px] leading-[1.9] text-[#333]">
            <div className="text-right">
              <p>产品研发部</p>
              <p>2026 年 10 月 19 日</p>
            </div>
          </div>

          <div className="mt-10 border-t border-[#ececec] pt-2 text-center text-[9px] text-[#aaa]">
            第 1 页　共 3 页
          </div>

          {/* Word 批注 */}
          <div className="absolute -right-[172px] top-[230px] hidden w-[150px] rounded-[3px] border border-[#e8c36a] bg-[#fff9e6] p-2 text-[9px] leading-[1.6] text-[#6b5a2e] shadow-sm xl:block">
            <div className="mb-1 flex items-center gap-1 font-semibold text-[#8a6d3b]">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#8a6d3b] text-[7px] text-white">王</span>
              王磊
            </div>
            这里补充一下数据来源。
          </div>
        </div>
      </div>

      <div className="flex h-[22px] shrink-0 items-center justify-between border-t border-[#d9d9d9] bg-[#f3f3f3] px-3 text-[9px] text-[#666]">
        <span>第 1 页，共 3 页</span>
        <span className="hidden sm:inline">1,286 个字　中文（中国）</span>
        <span className="flex items-center gap-2">
          <span>100%</span>
          <span className="hidden h-[3px] w-[64px] rounded-full bg-[#d0d0d0] sm:block">
            <span className="block h-full w-[62%] rounded-full bg-[#2b579a]" />
          </span>
        </span>
      </div>
    </OfficeChrome>
  )
}

function Group({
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
  tone?: 'plain' | 'blue'
}): JSX.Element {
  return (
    <span
      className={cx(
        'flex h-[52px] w-[44px] flex-col items-center justify-end gap-1 rounded-[2px] pb-1 text-[8.5px]',
        tone === 'blue' ? 'bg-[#e8f0fb] text-[#2b579a]' : 'text-[#444] hover:bg-[#e8f0fb]'
      )}
    >
      {children}
      {label}
    </span>
  )
}

function MiniTool({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <span className="flex h-[24px] w-[38px] flex-col items-center justify-center rounded-[2px] text-[8px] text-[#555] hover:bg-[#e8f0fb]">
      <span className="flex h-[15px] items-center justify-center">{children}</span>
      <span className="max-w-[38px] truncate">{label}</span>
    </span>
  )
}
