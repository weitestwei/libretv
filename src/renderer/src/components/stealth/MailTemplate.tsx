import { useState } from 'react'
import Icon, { type IconName } from '../ui/Icon'
import { cx } from '../../lib/utils'
import OfficeChrome from './StealthChrome'

interface MailItem {
  id: number
  from: string
  subject: string
  preview: string
  time: string
  unread: boolean
  flagged?: boolean
}

const MAILS: MailItem[] = [
  {
    id: 1,
    from: '王磊',
    subject: '关于 2026 年 Q3 预算复核的会议纪要',
    preview: '附件是 Q3 预算执行情况的初稿，请重点确认以下三项…',
    time: '09:42',
    unread: true,
    flagged: true
  },
  {
    id: 2,
    from: '李娜',
    subject: '华东区域客户回访计划（第 4 周）',
    preview: '本周计划回访 6 家重点客户，其中两家需要产品同事同行…',
    time: '09:15',
    unread: true
  },
  {
    id: 3,
    from: '陈晨',
    subject: '品牌活动结余结转说明',
    preview: '附件为市场部 Q3 活动结余明细，请财务协助确认结转口径…',
    time: '昨天',
    unread: false
  },
  {
    id: 4,
    from: '周航',
    subject: '产品需求评审会改期至周四 14:00',
    preview: '因会议室冲突，本周需求评审调整到周四下午，议程不变…',
    time: '昨天',
    unread: true
  },
  {
    id: 5,
    from: '赵敏',
    subject: '云资源成本优化方案 v2',
    preview: '研发侧已完成第一轮压测，预计月度成本可下降 12%…',
    time: '周二',
    unread: false
  },
  {
    id: 6,
    from: '孙悦',
    subject: '客服工单周报（W39）',
    preview: '本周工单量环比上升 8%，主要集中在退款与账号问题…',
    time: '周一',
    unread: false
  },
  {
    id: 7,
    from: '系统通知',
    subject: '您的域账号密码将于 14 天后过期',
    preview: '请及时在自助平台更新密码，避免影响邮箱与内网访问…',
    time: '周一',
    unread: false
  }
]

const FOLDERS: Array<{ name: string; count?: number; icon: IconName; active?: boolean }> = [
  { name: '收件箱', count: 12, icon: 'clock', active: true },
  { name: '草稿', count: 2, icon: 'edit' },
  { name: '已发送', icon: 'external' },
  { name: '已删除', icon: 'trash' },
  { name: '垃圾邮件', count: 1, icon: 'alert' },
  { name: '存档', icon: 'database' }
]

export default function MailTemplate({ preview }: { preview: boolean }): JSX.Element {
  const [selected, setSelected] = useState(1)

  return (
    <OfficeChrome
      app="outlook"
      title="收件箱 - Outlook"
      status="已连接"
      preview={preview}
    >
      {/* 功能区标签 */}
      <div className="select-none border-b border-[#d9d9d9] bg-[#f3f3f3]">
        <div className="flex h-[25px] items-end overflow-hidden px-1 text-[10.5px]">
          <button className="mr-1 flex h-[25px] items-center bg-[#0f6cbd] px-3 text-white" tabIndex={-1}>
            文件
          </button>
          {['开始', '发送/接收', '文件夹', '视图', '帮助'].map((tab, index) => (
            <button
              key={tab}
              tabIndex={-1}
              className={cx(
                'flex h-[25px] shrink-0 items-center border-b-2 px-2.5',
                index === 0
                  ? 'border-[#0f6cbd] bg-white text-[#0f6cbd]'
                  : 'border-transparent text-[#4b4b4b] hover:bg-white/70'
              )}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="hidden h-[80px] items-stretch overflow-hidden bg-white px-1 sm:flex">
          <Group label="新建">
            <BigTool label="新建邮件" tone="blue">
              <Icon name="edit" size={20} />
            </BigTool>
            <div className="grid grid-cols-2 gap-0.5">
              <MiniTool label="会议">
                <Icon name="calendar" size={13} />
              </MiniTool>
              <MiniTool label="联系人">
                <Icon name="user" size={13} />
              </MiniTool>
              <MiniTool label="任务">
                <Icon name="check" size={13} />
              </MiniTool>
              <MiniTool label="更多">
                <Icon name="more" size={13} />
              </MiniTool>
            </div>
          </Group>

          <Group label="删除">
            <div className="grid grid-cols-2 gap-0.5">
              <MiniTool label="删除">
                <Icon name="trash" size={13} />
              </MiniTool>
              <MiniTool label="存档">
                <Icon name="database" size={13} />
              </MiniTool>
              <MiniTool label="垃圾邮件">
                <Icon name="alert" size={13} />
              </MiniTool>
              <MiniTool label="清理">
                <Icon name="refresh" size={13} />
              </MiniTool>
            </div>
          </Group>

          <Group label="响应">
            <div className="flex gap-1">
              <MiniTool label="答复">
                <Icon name="arrow-left" size={13} />
              </MiniTool>
              <MiniTool label="全部答复">
                <Icon name="skip-prev" size={13} />
              </MiniTool>
              <MiniTool label="转发">
                <Icon name="skip-next" size={13} />
              </MiniTool>
            </div>
          </Group>

          <Group label="标记" className="hidden md:flex">
            <div className="grid grid-cols-2 gap-0.5">
              <MiniTool label="已读">
                <Icon name="eye" size={13} />
              </MiniTool>
              <MiniTool label="标记">
                <Icon name="star" size={13} />
              </MiniTool>
              <MiniTool label="分类">
                <Icon name="filter" size={13} />
              </MiniTool>
              <MiniTool label="跟进">
                <Icon name="clock" size={13} />
              </MiniTool>
            </div>
          </Group>

          <Group label="移动" className="hidden lg:flex">
            <div className="flex gap-1">
              <MiniTool label="移动到">
                <Icon name="arrow-down" size={13} />
              </MiniTool>
              <MiniTool label="规则">
                <Icon name="sort" size={13} />
              </MiniTool>
              <MiniTool label="阻止">
                <Icon name="lock" size={13} />
              </MiniTool>
            </div>
          </Group>

          <Group label="查找" className="hidden xl:flex">
            <div className="flex gap-1">
              <MiniTool label="搜索">
                <Icon name="search" size={13} />
              </MiniTool>
              <MiniTool label="筛选">
                <Icon name="filter" size={13} />
              </MiniTool>
            </div>
          </Group>
        </div>

        {/* 窄窗口下的紧凑工具栏 */}
        <div className="flex h-10 items-center gap-2 border-b border-[#e2e2e2] bg-white px-3 text-[11px] text-[#0f6cbd] sm:hidden">
          <span className="flex items-center gap-1 rounded bg-[#0f6cbd] px-2.5 py-1 text-white">
            <Icon name="edit" size={12} /> 新建
          </span>
          <span className="flex items-center gap-1 px-1">
            <Icon name="arrow-left" size={13} /> 答复
          </span>
          <span className="flex items-center gap-1 px-1">
            <Icon name="skip-next" size={13} /> 转发
          </span>
          <span className="flex items-center gap-1 px-1">
            <Icon name="trash" size={13} /> 删除
          </span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* 文件夹 */}
        <div className="hidden w-[190px] shrink-0 flex-col border-r border-[#e2e2e2] bg-[#faf9f8] xl:flex">
          <div className="flex h-9 items-center justify-between px-3 text-[10.5px] font-semibold text-[#5b5b5b]">
            收藏夹
            <span className="text-[13px] font-normal text-[#888]">+</span>
          </div>
          <div className="px-1.5">
            {FOLDERS.map((folder) => (
              <div
                key={folder.name}
                className={cx(
                  'relative flex h-[30px] items-center gap-2 rounded-[3px] px-2 text-[11.5px]',
                  folder.active ? 'bg-[#cfe4f7] font-medium text-[#0f4c81]' : 'text-[#3b3b3b] hover:bg-[#f0f0f0]'
                )}
              >
                {folder.active && <span className="absolute inset-y-0 left-0 w-[3px] rounded-l bg-[#0f6cbd]" />}
                <Icon name={folder.icon} size={14} className={folder.active ? 'text-[#0f6cbd]' : 'text-[#6b6b6b]'} />
                <span className="truncate">{folder.name}</span>
                {folder.count !== undefined && (
                  <span className={cx('ml-auto text-[10px]', folder.active ? 'font-semibold text-[#0f6cbd]' : 'text-[#777]')}>
                    {folder.count}
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="mt-3 px-3 text-[10.5px] font-semibold text-[#5b5b5b]">我的文件夹</div>
          <div className="mt-1 px-1.5 text-[11.5px] text-[#3b3b3b]">
            {['项目组', '部门通知', '财务共享', '会议邀请'].map((name) => (
              <div key={name} className="flex h-[27px] items-center gap-2 rounded-[3px] px-2 hover:bg-[#f0f0f0]">
                <span className="h-[7px] w-[7px] rounded-full bg-[#0f6cbd]/60" />
                <span className="truncate">{name}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 邮件列表 */}
        <div className="hidden w-[320px] shrink-0 flex-col border-r border-[#e2e2e2] bg-white sm:flex xl:w-[340px]">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#ececec] px-3">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-[#1f1f1f]">收件箱</span>
              <span className="rounded-full bg-[#0f6cbd]/10 px-1.5 py-0.5 text-[9px] text-[#0f6cbd]">12 封未读</span>
            </div>
            <div className="flex items-center gap-2 text-[#6b6b6b]">
              <Icon name="filter" size={13} />
              <Icon name="sort" size={13} />
            </div>
          </div>
          <div className="border-b border-[#ececec] px-3 py-2">
            <div className="flex h-7 items-center gap-2 rounded-[3px] border border-[#d9d9d9] bg-[#faf9f8] px-2 text-[10.5px] text-[#8a8a8a]">
              <Icon name="search" size={12} />
              搜索邮件
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {MAILS.map((mail) => {
              const active = mail.id === selected
              return (
                <button
                  key={mail.id}
                  onClick={() => setSelected(mail.id)}
                  className={cx(
                    'relative flex w-full flex-col gap-1 border-b border-[#f0f0f0] px-3 py-2.5 text-left transition-colors',
                    active ? 'bg-[#e8f2fb]' : 'hover:bg-[#f7f7f7]'
                  )}
                >
                  {active && <span className="absolute inset-y-0 left-0 w-[3px] bg-[#0f6cbd]" />}
                  <div className="flex items-center gap-2">
                    {mail.unread && <span className="h-[6px] w-[6px] shrink-0 rounded-full bg-[#0f6cbd]" />}
                    <span className={cx('truncate text-[11.5px]', mail.unread ? 'font-semibold text-[#1f1f1f]' : 'text-[#3b3b3b]')}>
                      {mail.from}
                    </span>
                    {mail.flagged && <span className="text-[10px] text-[#c00000]">⚑</span>}
                    <span className="ml-auto shrink-0 text-[9.5px] text-[#8a8a8a]">{mail.time}</span>
                  </div>
                  <p className={cx('truncate text-[11px]', mail.unread ? 'font-medium text-[#1f1f1f]' : 'text-[#4b4b4b]')}>
                    {mail.subject}
                  </p>
                  <p className="line-clamp-1 text-[10px] text-[#8a8a8a]">{mail.preview}</p>
                </button>
              )
            })}
          </div>
        </div>

        {/* 阅读窗格 */}
        <div className="flex min-w-0 flex-1 flex-col bg-white">
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[#ececec] px-3">
            <button className="flex items-center gap-1 rounded-[3px] px-2 py-1 text-[10.5px] text-[#0f6cbd] hover:bg-[#e8f2fb]">
              <Icon name="arrow-left" size={13} /> 答复
            </button>
            <button className="flex items-center gap-1 rounded-[3px] px-2 py-1 text-[10.5px] text-[#0f6cbd] hover:bg-[#e8f2fb]">
              <Icon name="skip-prev" size={13} /> 全部答复
            </button>
            <button className="flex items-center gap-1 rounded-[3px] px-2 py-1 text-[10.5px] text-[#0f6cbd] hover:bg-[#e8f2fb]">
              <Icon name="skip-next" size={13} /> 转发
            </button>
            <div className="flex-1" />
            <button className="rounded-[3px] p-1.5 text-[#777] hover:bg-[#f0f0f0]">
              <Icon name="trash" size={14} />
            </button>
            <button className="rounded-[3px] p-1.5 text-[#777] hover:bg-[#f0f0f0]">
              <Icon name="star" size={14} />
            </button>
            <button className="rounded-[3px] p-1.5 text-[#777] hover:bg-[#f0f0f0]">
              <Icon name="more" size={14} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
            <div className="flex items-start gap-2">
              <h2 className="text-[16px] font-semibold leading-snug text-[#1f1f1f]">
                关于 2026 年 Q3 预算复核的会议纪要
              </h2>
              <span className="mt-1 rounded-[2px] bg-[#c00000] px-1.5 py-0.5 text-[8.5px] font-medium text-white">
                重要
              </span>
            </div>

            <div className="mt-3 flex items-start gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#0f6cbd] text-[11px] font-medium text-white">
                王
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-[11.5px] font-semibold text-[#1f1f1f]">王磊</span>
                  <span className="text-[10px] text-[#8a8a8a]">&lt;wanglei@company.com&gt;</span>
                  <span className="ml-auto text-[10px] text-[#8a8a8a]">2026-10-19 09:42</span>
                </div>
                <p className="mt-0.5 text-[10px] text-[#8a8a8a]">
                  收件人：项目组　抄送：财务部、预算管理组
                </p>
              </div>
            </div>

            <div className="mt-4 border-t border-[#ececec] pt-4 text-[11.5px] leading-[1.85] text-[#333333]">
              <p>各位好，</p>
              <p className="mt-2">
                附件是 Q3 预算执行情况的初稿，请重点确认以下三项：
              </p>
              <p className="mt-2">1. 销售一部超额部分的奖金计提口径；</p>
              <p>2. 市场部品牌活动结余的结转方式；</p>
              <p>3. 研发部云资源成本的分摊比例。</p>
              <p className="mt-2">
                请在周四 18:00 前回复确认。如果没有异议，我会在周五的部门例会上同步最终版本。
              </p>
              <p className="mt-2">谢谢。</p>
              <p className="mt-4 text-[#555555]">王磊</p>
              <p className="text-[10.5px] text-[#8a8a8a]">财务部 · 预算管理组 · 分机 8621</p>

              <div className="mt-4 flex max-w-[340px] items-center gap-2.5 rounded-[3px] border border-[#e2e2e2] bg-[#faf9f8] px-3 py-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-[3px] bg-[#217346] text-[9px] font-bold text-white">
                  XLS
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[10.5px] text-[#333333]">Q3预算执行明细.xlsx</p>
                  <p className="text-[9.5px] text-[#8a8a8a]">86 KB · 已通过安全检查</p>
                </div>
              </div>
            </div>

            <div className="mt-5 border-t border-[#ececec] pt-3">
              <div className="flex items-center gap-2 text-[10.5px] text-[#0f6cbd]">
                <Icon name="arrow-left" size={12} />
                答复
              </div>
              <div className="mt-2 h-14 rounded-[3px] border border-[#d9d9d9] bg-white px-3 py-2 text-[10.5px] text-[#a0a0a0]">
                输入回复内容…
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex h-[22px] shrink-0 items-center justify-between border-t border-[#d9d9d9] bg-[#f3f3f3] px-3 text-[9px] text-[#666]">
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#107c10]" />
          已连接
        </span>
        <span className="hidden sm:inline">12 封未读 · 上次更新 09:42</span>
        <span>100%</span>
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
        'flex h-[52px] w-[50px] flex-col items-center justify-end gap-1 rounded-[2px] pb-1 text-[8.5px]',
        tone === 'blue' ? 'bg-[#e8f2fb] text-[#0f6cbd]' : 'text-[#444] hover:bg-[#e8f2fb]'
      )}
    >
      {children}
      {label}
    </span>
  )
}

function MiniTool({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <span className="flex h-[24px] w-[38px] flex-col items-center justify-center rounded-[2px] text-[8px] text-[#555] hover:bg-[#e8f2fb]">
      <span className="flex h-[15px] items-center justify-center">{children}</span>
      <span className="max-w-[38px] truncate">{label}</span>
    </span>
  )
}
