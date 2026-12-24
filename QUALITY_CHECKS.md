# 工程验证记录

## 当前验证（0.6.11 / 23，2026-12-24）

本轮为音乐模块重构与界面重设计，未放宽发布签名、局域网默认拒绝或渲染进程不授权策略：

- **音乐舞台与多源界面重设计**：新增 `Music Studio` 主题（天青/紫罗兰，覆盖 `.music-page` 及 Android `[data-platform='android'] [data-accent='rose']` 旧变量，保持 `prefs.ts` 主题枚举不变）；新增音乐导航胶囊与快速搜索、舞台 Hero 与实时歌词继续聆听卡、音源广场；发现页重构为「多源聚合 / 开放整曲 / 网易云流行」三视图与逐源流式状态芯片；曲库/电台/歌单详情统一新视觉；全屏播放器修正 `.now-vinyl` 被旧样式压成 14px 方角导致的方盘旋转问题，新增点击歌词跳转；迷你播放条新增当前歌词行滚动与音质徽标。新增自定义音源（JSON/M3U/PLS/RSS）导入/同步/删除弹窗。
- **音源接入（参考 MusicDock）**：`src/renderer/src/music/providers/` 新增 11 个源适配器（默认开 8：netease/kuwo/fivesing/audius/ccmixter/wikimedia/jamendo/fma；默认关 3：qq/kugou/archive）。逐源 12 秒超时隔离、流式返回、重排降权翻唱/伴奏与音质归一化；商业源播放地址按需懒解析并在切歌时中止在途请求，持久化恢复时不复用旧直链。`flac.music.hi.cn` 上游迁移至 `myhkw` 后的参数已适配（`platform=myhkw`、Referer/Origin、`media_id`），但不再作为多源聚合默认源。
- **版权与下载安全**：商业源（netease/kuwo/qq/kugou/fivesing）及旧 flac 解析源禁止下载；CC/开放许可源按 `license` 展示并允许下载（Audius 仍要求艺术家 `downloadable=true`）。下载经主进程错误页/魔数拦截与后缀修正，写入 IndexedDB 前再校验 16KB 下限与真实时长/码率，拦截试听片段。
- **网络策略**：新增 `src/main/music-http.ts` 与 `src/shared/musicBridge.ts`：白名单请求头（禁止页面传 Cookie/Authorization），独立内存 Session 隔离 Cookie，公网全量 DNS 校验、手动重定向逐跳复检与跨源清理站点头、字节上限读取；Chromium 失败回退 `fetchWithTimeout` pinned 直连。Android `Bridge.kt` 新增 `music.request` / `music.probeAudio` 并扩展下载 headers，全部经 `Http.callFactory()` 走既有 NetworkPolicy 公网策略。无任何新增局域网授权入口，渲染层权限未被用作授权依据。
- **全量门禁**：`npm run verify:github` 完整通过：类型检查；Vitest **70 个文件 / 1060 项**全部通过（含新增 providers、useProviderSearch、musicBridge、downloadSafety、resultFilter 与音乐状态懒解析测试；首轮全量运行中 `music.test.ts` 的 A→B→A flac 歌词竞态用例因 `mustReResolve` 误覆盖 flac 原分支失败，修正限定范围后完整门禁重跑全绿；更早一次全量运行仅 `homeCache.catalog.test.ts` 收尾删除临时目录出现 Windows EPERM 句柄竞争，单独复跑通过）；质量工具 72 项（71 通过、1 项 Windows 符号链接权限跳过）；桌面生产构建、fresh Android Web、Android Debug 单测（**46 类 / 379 项，377 通过、2 项真实网络测试禁用跳过、0 失败**）、Debug APK inspect（`io.github.weitestwei.libretv`、0.6.11 / 23、`debuggable=true`）全部通过。
- **真实应用 GUI 与网络实测（隔离临时 userData，真实 IPC 与真实上游）**：
  - 首页点击「播放全部」真实播放 SoundHelix（`readyState=4`，`currentTime` 推进 > 1.6s）。
  - 多源搜索 `lofi` 逐源返回，约 2 秒出现 48 首合并结果（网易云 12、Audius 12、Jamendo 12、FMA 12；酷我、5sing 与当时返回 502 的 ccMixter 被隔离标为「不可用」）。
  - 通过「可下载 CC」筛选真实下载一首开放曲库曲目：完整完成懒解析、原生拉流、文件头/时长校验与 IndexedDB 入库（toast「已下载到本地音乐库」，曲库列表可见）。
  - CC 曲目通过懒解析真实播放推进（`readyState=4`，`currentTime > 1.4s`）；构造带 LRC 的持久化曲目恢复后歌词正确高亮，点击第 5 行歌词后播放位置跳至约 17 秒。
  - 1440×920 与 420×780 下首页、多源搜索、全屏播放器横向溢出均为 0（`scrollWidth === clientWidth`）。Android Web 构建（`build:android:web`）在手机尺寸 390×844 下截图验证排版与主题变量生效。
  - **当前测试环境网络限制（如实记录）**：本机出口代理 `127.0.0.1:7897` 为海外机房 IP，直连与经代理访问中国大陆域名（`music.163.com`、`search.kuwo.cn`、`mobi.kuwo.cn`、`c.y.qq.com`、`u.y.qq.com`、`m.kugou.com`、`5sing.kugou.com`）均在 TCP/TLS 阶段被重置（`ECONNRESET` / `ERR_CONNECTION_CLOSED`）；酷我 CDN（`kw-er.kuwo.cn`）亦被重置；GD 音乐台镜像被 Cloudflare 挑战页拦截。因此网易云搜索结果列表（经海外 Meting 节点）可展示，但其音频 CDN 在当前海外出口下未能实测播通；国内商业源播放链路在国内正常宽带下的实机表现待用户网络验收。Audius（5/5 探针 200）、FMA（fileUrl 200 `ID3`）、Jamendo（Openverse 检索，流 200 `ID3`）、Wikimedia（200 `OggS`）与 ccMixter（部分时段 200 `ID3`、测试后期上游 nginx 502）均为实测状态。
  - `online-playback-check.cjs` 已更新到新版多源页（开放源严格推进；商业源与电台默认报告外部可达性并支持严格模式环境变量）。自定义音源弹窗经类型检查与解析器单测覆盖，真实公网清单 URL 的 UI 导入流程未做端到端验收；未运行任何 Windows 安装器、未做 Android 真机覆盖安装升级与弱网长时播放验收。
- **产物核验（Windows 包内 `app.asar` 与 APK 内 Web bundle 均已解包确认包含新版 `music:request` 主进程桥与新版音乐页面代码）**：
  - Windows 安装版：121,862,149 bytes / SHA-256 `6b0311823d4e217dbb96982744ad416ab88b6ba6600a7fd05d22fea60a52f7a5`，内嵌版本精确 0.6.11、`NotSigned`（UNSIGNED-MANUAL）。
  - Windows 便携版：110909341 bytes / SHA-256 `a81edb330b11779b4ad9675294f616ff5fbb8d29e4f620aaabe7f26f9dcc031c`，内嵌版本精确 0.6.11、`NotSigned`（UNSIGNED-MANUAL）。
  - Android 正式签名 APK：6722719 bytes / SHA-256 `3cbec7dd25f760767a0a1eb4bb1ee6208e7f86901dc4c235406c2e2d79330e3d`，`io.github.weitestwei.libretv`、0.6.11 / 23、`debuggable=false`、签名 `verified`、非 Debug，公开证书 SHA-256 沿用批准指纹 `60f2ed652b4b9e329d34c1cdba578a28f6bf4cd5e46b97edab425a224909a06f`（与同包名 0.6.7~0.6.10 正式版签名连续，可覆盖升级）。
- 本地发布目录 `release/github-update-0.6.11/`（平铺安装包、`latest.json`、`SHA256SUMS`、`index.html`）与公开源码快照 `release/github-source-0.6.11/`（423 文件 / 4,463,380 bytes，含 `docs/`）均已生成并经工具链二次哈希/版本/报告核验。


---


## 0.6.10 / 22 历史验证（2026-12-14）

- 本版本为界面细节修复，不改播放内核与网络策略：①首页与详情的竖版海报按原始比例完整显示（封面 `object-fit: contain`），不再被拉成横幅或裁掉人物；②≤639px 宽窗口只让标题与封面并排，简介、操作按钮与续看进度使用整行宽度，详情主按钮不再与封面重叠；③矮窗口（≤800px 高）先收起侧栏状态卡与说明，源管理/设置保持固定可点，收藏与下载首屏可见；④电视布局的通用 flex 规则不再覆盖竖版详情网格；⑤换片时保留已识别的海报布局，新图加载期间不塌回单列。
- `npm run verify:github` 完整通过：类型检查、55 个文件 / 990 项 Vitest、质量门禁 72 项（71 通过、1 项因 Windows 文件符号链接权限跳过）、桌面生产构建、fresh Android Web、Android Debug 单测（真实网络测试禁用）、Debug APK 构建与 inspect；Debug APK 为 `io.github.weitestwei.libretv`、0.6.10 / 22。
- 首次 Android 单测因一个被终止的旧 Gradle 进程仍占用 `test-results/.../output.bin` 失败（33 秒、非用例失败）；`gradlew --stop` 清理守护进程后完整门禁重跑通过，未修改业务逻辑。
- 界面实测（离线 fixture，桌面渲染层）：390×844 首页/详情封面 88×132、按钮整行且与封面无重叠、横向溢出 0；400×320 无横向溢出；900×664 图标侧栏 10 个入口全部可点；1280×720 侧栏无滚动溢出、收藏/下载/源管理/设置全部可点；1360×860 全部入口可点；`?fixture-tv=1` 在 1600×900 下详情为双列，封面右对齐。
- Windows 手动包（UNSIGNED-MANUAL）：安装版 121,834,200 bytes / SHA-256 `911284feeba93209c520561f7e82ec9cdd7db1ae6788654af94d3282553d61ca`；便携版 110,879,544 bytes / SHA-256 `a57a246357de61be392a6cf11725a10d912112668f438ec88884adf3e26651e9`；两者均为精确 0.6.10、`NotSigned`。
- Android 正式签名包：6,687,662 bytes / SHA-256 `a0b52e8b55bcd64ddfc21a36ce0e4fb17cce02cad94a8829acd0cef9fd2bad1b`，0.6.10 / 22、`debuggable=false`、签名 verified，公开证书 SHA-256 沿用 0.6.7 批准值 `60f2ed652b4b9e329d34c1cdba578a28f6bf4cd5e46b97edab425a224909a06f`。
- 本地发布目录 `release/github-update-0.6.10/`（安装包、`latest.json`、`SHA256SUMS`、`index.html`）与源码快照 `release/github-source-0.6.10/`（379 文件 / 4,171,569 bytes，含 `docs/`）已生成；未上传、未创建 git 提交、未运行安装器，真实设备升级与弱网播放回归未做验收。

## 0.6.9 / 21 历史验证（2026-12-11）

- 本版本包含：①网络/播放/流畅度三轮优化（桌面连接复用与 DNS 短缓存、Android Policy DNS 短 TTL、双端直播并行拉取、持续缓存暂停刹车与 600 秒窗口、桌面缓存 IO 去热化、切集轻量换源、Android WifiLock 超时与缓存细粒度锁、列表 memo 化与搜索快照节流、音乐进度 1Hz 节流与小键持久化）；②UI 设计系统升级（统一 editorial 设计语言：Inter 优先字体栈、五档字阶、圆角分级、海报/面板阴影、cinema 缓动与页面/海报入场动画；解除旧扁平层对圆角/阴影/音乐极光的误杀；按钮、弹层、卡片、侧栏、空态与六个核心页面视觉层级重塑）。
- 桌面完整门禁 `npm run verify -- --desktop-only` 通过：53 个文件 / 980 项 Vitest、质量门禁、桌面生产构建（Android 显式未验证）。Android 离线回归 46 个类 / 379 项，377 通过、2 项真实网络测试跳过、0 失败。真实 Android TV 设备/系统镜像与弱网长时播放回归仍未做验收。
- Windows 手动包与 Android 正式签名包的实际摘要、大小与报告见发布目录 `release-manifest*.json`；证书指纹沿用 0.6.7 批准值。

## 0.6.8 / 20 历史验证（2026-12-10）

- 本版本新增 Android TV / 大屏遥控支持：电视 UA 自动启用大屏布局（完整侧栏标签、放大字号/海报/选集、安全边距、居中弹层），设置中可独立开关布局与焦点导航；方向键空间导航、路由滚动重置、搜索页电视不自动聚焦、直播页/发现页/音乐轨道电视密度补齐；Android 原生播放器遥控焦点框、左右快进快退、菜单键选集、预测性返回回调与返回优先级（关面板→解锁→收起控件→退出）；网页弹层与音乐全屏页响应 Android 实体返回键。电视 banner 与 Leanback 启动入口已加入清单。
- 桌面完整门禁 `npm run verify -- --desktop-only` 通过：53 个文件 / 980 项 Vitest、质量门禁、桌面生产构建（Android 显式未验证）。Android 离线回归 46 个类 / 379 项，377 通过、2 项真实网络测试跳过、0 失败；legacy Debug APK inspect 通过（0.6.8 / 20）。真实 Android TV 设备/系统镜像未做验收，电视专属行为为策略与单测级验证。
- Windows 手动包与 Android 正式签名包的实际摘要、大小与报告见发布目录 `release-manifest*.json`；证书指纹沿用 0.6.7 批准值。

## 0.6.7 / 19 历史验证（2026-12-08）

- Android 正式版首次使用仓库外的独立发布密钥签名：包名 `io.github.weitestwei.libretv`、0.6.7 / 19、`debuggable=false`，APK v2 完整性通过。APK 6,655,153 bytes / SHA-256 `dc9ef230144e0022e41171dfe01f6a40825fa3f62556d1a3f842104fd536b963`；公开签名证书 SHA-256 `60f2ed652b4b9e329d34c1cdba578a28f6bf4cd5e46b97edab425a224909a06f`。密钥与密码保存在仓库外，需由发布者离线备份。
- 更新检查新增“暂未提供本平台安装包”状态：有效清单缺少 Android 条目时显示中性提示并允许重新检查，不误报已是最新版；网络错误、畸形清单、版本代码、包名、摘要、Debug 类型和签名连续性校验保持原语义。
- 类型检查通过；更新相关 5 个文件 / 161 项 Vitest 通过。
- Android 离线回归为 45 个类 / 368 项，366 通过、2 项真实网络测试跳过、0 失败。首次全量运行有一项电影侠超时用例因测试内固定休眠的调度抖动失败；改为显式等待取消后复核通过，原始失败日志保留，未修改业务逻辑。
- Windows 0.6.7 安装版 / 便携版已生成。标准打包两次在生成完整两件产物前异常退出，直接运行同一打包 worker 成功；首次校验因安装版 PowerShell 超时失败，失败报告保留，对同一组实际文件复验通过（`release-manifest-rechecked.json`），均为精确 0.6.7、`NotSigned`、无签名及时间戳证书。安装版 121,820,401 bytes / SHA-256 `c19be4567a2a81777ca4d2f23f6417ff5e6d3a9f74861f74fbe4f85ea2870dab`，便携版 110,852,457 bytes / SHA-256 `4042afeb2f5484b369da5d3c18a882b6f77f6b0cf7556413f1958d99d12a4d06`。未执行安装器。
- 更新清单 `latest.json` 同时包含 Windows 与 Android，Android `versionCode=19`；发布工具对三件实际产物重新校验通过。未做真机安装、Debug 到正式版覆盖升级或用户网络下的电影侠端到端验证；已安装同包名 Debug 测试版无法被正式签名覆盖，首次安装正式版需卸载测试版（数据会清空）。

## 0.6.6 / 18 历史验证（2026-12-08）

- `npm run verify:github` 完整通过：类型检查、49 个文件 / 949 项 Vitest、72 项质量工具（71 通过、1 项因 Windows 文件符号链接权限跳过）、桌面生产构建、fresh Android Web、GitHub 目标 Android Debug 单测和实际 APK inspect。
- Android 离线回归为 45 个类 / 365 项，363 通过、2 项真实网络测试跳过、0 失败。实际 APK 为 `io.github.weitestwei.libretv`、0.6.6 / 18、`debuggable=true`，APK v2 完整性通过；SHA-256 为 `528716a3f85a4b61f09c5d6d8546d22e2ea2d52befe22d8b5baa1ebc7254a9f5`。
- 首次全量运行出现模块冷加载、磁盘同步和临时目录占用超时。定向回归保留业务断言；清理改为有界异步重试，动态配置导入显式给 15 秒，Vitest 最多 4 个 worker。随后同一完整门禁全部通过，未跳过失败用例或修改业务逻辑。
- Windows 0.6.6 安装版 / 便携版已生成。首次检查因安装版 PowerShell Authenticode 超时失败，失败报告保留；对同一组实际文件完整复验通过（`release-manifest-rechecked.json`），均为精确 0.6.6、`NotSigned`、无签名及时间戳证书。安装版 121,820,416 bytes / SHA-256 `f9d80b9a51e7008724dcc3ae7abea8860acc3ba3106dc2d4353b529dd2e42f6c`，便携版 110,852,704 bytes / SHA-256 `0da945742a95a60e560a8be0fba78cc6df39245d2bd7d73ed5c946d4b184e777`。未执行安装器。
- 本版本包含下述 Android 电影侠 AliDNS / Google DoH 回退修复，仍未在用户网络复现、未做正式签名、未安装到真机或模拟器。Windows 发行采用 `UNSIGNED-MANUAL`；Android 正式 APK 尚需外部独立签名，更新清单暂不提供 Android 安装包。

0.6.7 及更早记录为历史留档，其中“本轮”“当前”指各自验证时点，不能替代 0.6.9 的验证和部署结论。

验证日期：2026-12-07。项目版本 **0.6.5 / Android versionCode 17**。GitHub 发行渠道、Windows 手动下载更新及 Android 并行包已实现，并生成本地安装包和发布目录。完整 `npm run verify` 通过；最终质量工具补充路径回归后为 72 项（71 通过、1 项跳过）。本轮未正式签名、未安装到真机/模拟器，未创建提交、推送源码、上传 Release 或启用 Pages。

## Android 电影侠线路查询修复（0.6.5 / 17）

- 用户反馈安卓刷新全部报错。代码检查确认旧 Android 三个 TXT 引导域共用唯一的 Google DoH 服务；未在用户手机网络复现，不能把具体失败直接归因于 Google 不可达或源地址失效。
- 改为固定 AliDNS 标准 RFC 8484 二进制 TXT 主查询，异常或没有有效线路时回退到固定 Google DNS JSON；首次尝试最多使用剩余预算的一半，整体仍受原发现截止时间约束。不接收页面或响应指定的解析器地址，不新增依赖，不放宽公共网络和 TLS 校验。
- 新增 DNS wire 报文边界、问题绑定、压缩名称/CNAME、TXT 分片、截断/循环拒绝回归；真实 DoH 传输通过离线注入验证 Google 不必可达、主查询超时/证书失败/无效记录回退、取消阻止备用请求、错误分类不泄露远端细节。
- `npm run typecheck` 与 3 个相关 Vitest 文件共 78 项通过；Android 发现、DoH 传输及 DNS wire 三个类的离线定向回归通过。随后使用 `--offline -Pdistribution=github -PincludeNetworkTests=false testDebugUnitTest assembleDebug` 完成全量 Android 回归：45 个类、365 项，363 通过、2 跳过、0 失败，并重建 Web assets 与实际 APK。所有传输均使用合成响应，未访问真实引导或业务主机，未做正式签名或真机安装。
- 修复包 `release/android-debug/LibreTV-Android-GitHub-0.6.5-DYXIA-FIX-DEBUG.apk` 为 8,603,563 bytes，SHA-256 `adea03c2164a4a1446d9525efccf3e34282749a4912faeadd4b28a3d21bd38bf`；apksigner 完整性、`io.github.weitestwei.libretv`、0.6.5 / 17、Debug 分类均已复验，公开证书 SHA-256 与此前 GitHub Debug 包一致。报告：`release/android-debug/github-0.6.5-dyxia-fix-inspection.json`。
- 此补丁独立生成 `DYXIA-FIX-DEBUG` APK；此前 `release/github-source-0.6.5/`、`release/github-update-0.6.5/` 与原 APK 保留原快照，未把补丁上传或加入正式更新清单。以后发布前需重新生成公开源码快照。

## 本轮验证（0.6.5）

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | 完整门禁通过；最终更新说明调整后再次通过 |
| `npm test` | 49 个文件、949 项通过 | 默认离线套件；真实网络集成测试未启用 |
| `npm run test:quality` | 72 项、71 通过、1 跳过，0 失败 | 含 Windows 构建策略、APK 分类、GitHub 目录/源码导出；Windows 无文件符号链接权限的一项显式跳过 |
| 桌面生产构建 | 通过 | 完整门禁与最终 Windows 手动打包均重建 main、preload、renderer |
| `npm run build:win:github` | 通过 | NSIS 安装版 + 便携版，0.6.5 精确版本资源，`NotSigned`、`UNSIGNED-MANUAL` |
| `npm run build:android:web` | 通过 | legacy 门禁和 GitHub Debug 构建前均先重建 Web assets |
| Android legacy `testDebugUnitTest` | 356 项、354 通过、2 跳过，0 失败 | 43 个类，真实外网测试显式禁用 |
| Android GitHub `testDebugUnitTest` | 356 项、354 通过、2 跳过，0 失败 | 独立目标再次运行，同样禁用真实外网测试 |
| legacy / GitHub `assembleDebug` + inspect | 均通过 | 两个实际 APK 均为 0.6.5 / 17，已验证 Debug 证书与 APK v2 完整性 |
| APK 组件/Provider 检查 | 通过 | aapt2 检查两端实际包名、显示名、完整 MainActivity 组件和各自 `.update-files` authority |
| `android-web-smoke.cjs` | 通过 | 离线首页、可取消搜索分页、最终页停止、源开关持久化；桌面合成桥，不是设备 E2E |
| Windows manual 回归 | 通过 | 仅 reveal；安装器执行、数据保存及退出均零调用；拒绝摘要/版本/签名异常、文件替换和迟到回调 |
| 手动更新页面检查 | 通过 | 浏览器 390px 合成响应，进度、取消后重下、下载完成及“打开下载位置”反馈；普通自动点击有工具超时，取消/重下使用 DOM 点击验证；截图核对布局，未运行真实安装器 |
| GitHub 本地发布准备 | 通过 | 实际 EXE fresh 复验及复制时重算摘要；生成平铺附件、下载页、清单和 SHA-256；下载页显式浅色背景保证暗色浏览器内的对比度；无 Android 占位链接 |

## 本轮功能：GitHub 发行渠道（0.6.5）

- GitHub 构建固定 `https://weitestwei.github.io/libretv/latest.json`，Windows 安装包指向 `weitestwei/libretv` 的 `v0.6.5` Release 附件。更新模式只在主进程编译时决定；页面、清单与运行时环境均不能切换信任策略或指定安装路径。
- Windows manual 复用 HTTPS/DNS 固定、流式大小/摘要、取消与代次隔离；严格检查可接受签名状态及内嵌版本。下载到用户 Downloads 下，经原生确认、文件与签名/版本复验后只打开文件位置，不执行 EXE、不保存退出。默认 signed 仍校验 Authenticode 与发布者连续性，不回退至 manual。
- Android `-Pdistribution=github` 只映射 `io.github.weitestwei.libretv` 和“LibreTV GitHub”；默认 legacy 为 `com.libretv.mobile`，namespace 与 Gradle 任务名保持。新包与旧版并行安装、数据独立，不能承诺收藏/历史自动迁移；未来正式更新继续要求同一新签名。
- 发布工具严格区分 `UNSIGNED-TEST`、`UNSIGNED-MANUAL` 与 signed；manual 清单可先只含 Windows，Android 如加入仍必须是目标包名、精确版本、非 Debug 且具获准公开证书指纹的正式 APK。不能把 inspect 报告或 Debug 包当发行结果。
- 源码导出仅复制公开源码、LICENSE 与生成的公开 Gradle 默认值，排除密钥、环境/本地配置、依赖、构建及安装包；不读取本地 `gradle.properties`。输出必须是新目录；已修复 Windows 大小写与 junction 别名绕过输出目录边界，新增两项回归均通过。
- README 包含外部交互式创建签名、备份、受控构建和公开指纹核对说明。本轮未执行 keytool、正式签名或任何 GitHub 写入。

## 前轮功能：搜索、续播与在线更新（0.6.4）

- 双端聚合搜索逐源发布当前页快照，整轮共享最多 6 秒预算；Android 从桥接入队时开始计时。相同查询复用在途工作，30 秒 / 40 项 / 8 MiB 有界缓存减少重复请求；换词、离页和最后订阅者取消会退休旧任务。分页按元数据、空页、重复页和旧页码终止，源配置和请求头身份参与隔离。
- 冷启动先等待设置，再按唯一线路名与集名对齐最新详情；身份不能确认时不继承旧进度。播放地址失效会重新获取详情和解析地址，恢复当前观看位置；代理保留播放列表上游失败状态，避免把 403 等错误当成成功内容。Android 保存当前集与位置，Activity / 进程恢复时刷新详情和地址，不从旧状态恢复 LAN 授权。
- 设置新增在线更新：检查版本、更新说明、进度、取消、重试及系统安装入口。发布源由构建时的 `LIBRETV_UPDATE_URL` 固定；未配置时不发起检查请求。原生校验 HTTPS、公共网络策略、大小和 SHA-256；Windows 复验 Authenticode 与当前签名身份，Android 复验包名、版本代码、Debug 分类及签名连续性。
- `release:prepare-update` 从实际正式签名文件和通过的 signed 报告生成 `latest.json`、`SHA256SUMS`、下载页与安装包目录；重新核验文件及明确批准的公开证书指纹。离线 fixture 覆盖失败关闭、版本/签名/摘要不符、复制期间变更、旧输出保护和 HTML 转义。未使用本轮 Debug / unsigned 产物生成可对外发布的更新清单。
- 集成复核后补齐桌面主文档导航提交时的二次清理，阻止导航开始后注册的旧文档搜索跨页投递；更新状态以请求代次隔离，迟到快照或错误不能覆盖新操作，成功刷新会清理旧错误。
- 修复 Android 缓存空间竞态：迟到的空间失败仅阻塞启动该下载时的位置，避免覆盖已前进并回收空间的新位置；新增确定性并发回归。搜索自然截止统一使用绝对纳秒时间，避免毫秒舍入误报超时，10 项协调器回归全部通过。

## 前轮验证留档（0.6.3）

以下为 0.6.3 的既有结果，未在 0.6.4 上重复执行：桌面断流后 FFmpeg 解码缓存至片尾、隔离 Android 模拟器断流拖动播放、用户已选“电影侠 / 精品5”单集桌面与模拟器播放。0.6.3 时 `npm audit --json` 为 1 高 / 10 中 / 1 低，`npm ls --all` 退出 0；不作为本轮重新审计结论。

## 前轮功能：点播持续磁盘缓存（0.6.3）

- 桌面与 Android 均把有限窗口预取改为可自行推进的整集队列：从实际起播/续播位置开始，当前片和紧邻分片优先，后台并发默认 2，完成后继续排后续分片直到本集结尾；暂停期间继续下载，拖动后立即抢占目标位置。
- 新增磁盘缓存后端：完整分片先写临时文件，校验完成后原子提交；播放器按流读取，不把整集放进内存。桌面与 Android 默认额度 4 GiB，保留至少 512 MiB 空闲；达到上限时优先回收已播内容，再暂停较远预取，随播放推进继续。
- 缓存按播放会话、完整资源地址、请求头及授权上下文隔离；不同集、线路、清晰度不能串用。换集、切线路、退出播放页或窗口销毁时停止旧任务；Android 前台接管同一次下载，避免取消后重新回源。
- 设置默认开启“持续缓存本集”，可调额度并查看视频缓存占用、清理；播放器显示“已缓存至 xx:xx / 已缓存至片尾 / 空间不足”等真实状态。
- 修复桌面预取正文 12 秒总时限：区分连接、读取无进展和单任务总预算；master 播放列表定位到实际 media variant；慢片/断流按退避重试，恢复计数只在播放稳定推进后重置。
- 本轮回归新增桌面 `prefetch.continuous.test.ts`、`proxy.video-cache.test.ts`、`video-cache-disk.test.ts` 等，Android 新增 `ContinuousSegmentPrefetcherTest`、`VideoSegmentCacheTest`；覆盖取消/清理竞态、迟到结果、预算、空间上限、残片拒绝和前台接管。
- 真实源验收：在用户已选中的“电影侠线路发现 / 精品5”上播放《光阴之外》第1集（27:07）。桌面 0.6.3 测试包从 0:54 持续缓存到片尾，正常连续播放段无 waiting/stalled（手动跳转除外），跳到 25:00 约 2.1 秒恢复；Android 0.6.3 Debug 在隔离模拟器上 3 分钟监控全部 PLAYING、位置推进 176.19/176.6 秒、0 停顿，播放到 5:42 时状态已为“已缓存至片尾”，缓存约 204 MiB。只做只读搜索/详情/播放，未做账号、支付或凭据操作。

## 前轮功能：电影侠线路（实验，0.6.2）

- 基于用户提供的 APK 做静态分析，并用用户选中的真实线路做验证（含一次无字段匿名会话初始化 POST）：确认 3 个 TXT 引导域、2 个固定 HTTPS 引导地址、AES-256-CBC 线路记录格式，以及业务接口的 HMAC-SHA1 签名、AES-256-CBC 响应解密、请求头和首页/搜索/详情/播放响应结构。未运行 APK、未加载其 native 库、未外传 APK。
- 桌面主进程与 Android 原生/渲染层新增显式 `dyxia` 源类型，只在用户点击“刷新线路”时查询引导源；添加、启用或启动应用均不自动发现，也不加入默认源。
- 发现过程限制 15 秒总时限、响应字节、记录/字符片段数量和 128 条唯一线路；严格校验四字段、线路 ID 和公共 HTTPS 主机，冲突 ID 整体拒绝。
- 点击“选择此线路”会把线路 ID、`logic`、`cache` 和名称写入已保存源；首页、搜索、详情和播放只请求选中的 `logic` 地址，使用与 APK 一致的签名头，HTTPS 证书严格校验，不请求未选中的线路，不绕过 TLS。
- 首页由 `v6/vod/home.capi` 的区块生成；详情由 `v2/vod/detail.capi` 映射为播放线路，直接使用返回的签名 m3u8 直链。已用真实线路验证首页、详情和播放地址可取得。
- 关键词搜索 `vod/search/query` 要求服务端匿名会话。与 APP 首次进入主页一致，每个进程首次搜索向同一 `logic` 地址发送一次无字段 `POST user/anonymous`，从响应头 `X-Token` 取得令牌；之后带 `userId`/`X-Token` 签名分页查询 `vod/search/query`。令牌只存内存并在切线路时清除；不涉及手机号、密码或 HEN 风控。已用真实线路验证 416 条结果、分页与标题高亮清理。
- 搜索失败（线路不可用、匿名初始化失败）时按源返回明确错误，聚合页保留其他源结果，不伪造搜索结果。
- 旧配置缺少 `provider` 时仍按 CMS 读取；未知类型、dyxia 带 API/请求头/局域网授权、CMS 带线路字段、非法线路 ID/主机在读写两端均被拒绝，坏记录只丢弃单条。
- Android 三个 TXT 域通过标准 DoH JSON 查询，APK 固定引导地址仅用于已确认的 `name=vod` 请求。

## 累积修复（本轮回归仍覆盖）

- 桌面 IPC：设置输入只接受合法有限数、范围和字段；源重排验证并去重；源 URL/header/文本有界；直播清单与订阅文本流式大小/时限受控；源授权撤销期间异步播放解析不能重新签发 LAN grant，旧直播刷新不能覆盖当前源配置。
- 桌面数据：存档迁移逐条过滤损坏源/历史、归一非法设置；JSON 解析/读取整体失败时锁定保存，避免退出时以默认空库覆盖原始文件。
- 桌面缓存：CMS 目录缓存使用含源配置和请求头（摘要化）的 fingerprint；clear generation 阻止旧 in-flight 回填；首页磁盘快照同身份绑定并退休迟到 writer。
- 音乐播放：load session + AbortController 退休 pause/close/switch 的旧解析；旧结果、错误、play rejection、metadata seek 均按 session 隔离。Archive metadata resolver 支持取消。新增 state 生命周期回归。
- Android 网络：DNS/TCP/TLS/最终响应头共享每次 call 的 12 秒建立预算，redirect 共用预算；响应头后不将该预算施加到长直播 body，保留已有 call/read timeout、LAN pinning 和 revoke cancellation。
- Android 输入/存储：拒绝非有限历史进度、非法索引和越界设置；坏旧历史逐条过滤；Store 写入前校验，避免单条 Infinity 污染整个 JSON 数据库。
- Android 播放/媒体：视频通知回到现有 PlayerActivity 而非清出播放器；WebView 禁用条件缓存请求头并按策略返回 416/429/503 必要头；MediaStore export 任一路径失败/空流均清 pending item。
- 工程门禁：新增 fail-closed `npm run verify`，默认先查 Android SDK，再按序执行类型检查、离线单测、桌面构建、fresh Android Web、Gradle Debug 测试/APK 和 APK inspect；`--desktop-only` 会显式报告 Android NOT verified，不生成假通过结论。
- 桌面烟测：修复 `android-web-smoke.cjs` 的错误退出码和过期搜索契约，采用离线 fixture 和临时 profile，加入步骤/进程截止与失败门禁。

## 关键回归与边界

- 音乐目录：恢复内置 provider 正常重定向；自定义浏览器接口仍拒绝跳转；JSON、歌词、FLAC 响应按实际字节限制，覆盖超时、预先取消、慢正文、清理与 provider 回退。
- 线路发现：桌面新增发现协议、IPC 生命周期、预加载与源页面回归；Android 新增发现协议、会话并发/退休、存储迁移与非法字段测试。全部使用合成 TXT/JSON fixture 和本地传输桩，不访问真实引导或业务主机。
- 局域网：桌面按已保存源身份签发 exact-origin 权限，仅放行 RFC1918 / IPv6 ULA；跨 origin 后永久丢弃当前链路权限。订阅内容不能自授权。切换源 origin、撤销权限、停用或删除源撤销相关代理令牌和活动传输。
- 代理：新增 37 项局域网权限测试，与既有 23 项预取测试共同通过；覆盖重定向、HTML、播放列表、预取、缓存隔离、令牌伪造/过期/撤销和在途流清理。
- Android HTTP：所有 DNS 结果与逐跳重定向校验、已验证 IP 固定；默认拒绝私网/回环/链路本地/保留地址，保存源明确授权才放行 exact-origin RFC1918 / ULA。跨 origin 永久丢弃当前媒体会话权限，源 key + revision 撤销解析/播放/预取，撤销时取消在途流并拒绝继续读取。旧快照、已删除源 tombstone、同源不同源隔离均有离线回归。
- Android 播放：解析器只通过原生保存源与同源直播缓存签发短时一次性 `playTicket`；票据绑定文档身份、URL、源身份和 kind，消费后再复验 revision。无票据或失效票据保持公共访问；Activity 重建不恢复旧 LAN provenance，新 Intent 先保存旧进度并取消旧任务。HTML/HLS/key/map/segment/预取沿用同一单调降权会话。
- Android 资源：文本、字节、图片与通知封面按流限量，Content-Length 预检，超限不返回截断数据。WebView 外部 GET/HEAD 和公共 FLV 由原生策略返回流，关闭会取消上游；Range/206 头保留，错误显式返回，不回退到 Chromium 直连。FLV 暂不支持 LAN，主页面保持禁止混合内容。
- Android 桥：4 个工作线程、32 个排队任务，过载明确回调；消息通道校验 origin/main-frame，可信文档提交后才握手，回调使用文档专属 reply proxy。导航退休排队任务与 UI 回调，运行任务尽力中断并拒绝迟到结果。JS pending 上限 64、有超时、pagehide 统一 reject。原生票据与下载记录随页面退休清理。
- 共享播放参数：preload 与 Android 共用 `ResolvePlayParams` / `NativePlayParams`，解析结果校验类型且不复制 origin 声明；两端页面完整传递 kind、liveSourceId 和 opaque 票据。
- Electron preload：最终产物为单个 CommonJS `out/preload/index.js`，只 `require('electron')`，未产生 sandbox 无法加载的依赖分块。

## 依赖与安装

Electron 45.4.1、electron-vite 6.0.0、Vite 8.3.8、Vitest 5.1.1、electron-builder 26.18.0、React Router 7.18.6。React 18.3.1 与 Zustand 4 保留。

开发环境现要求 Node 24.19+（24.x）/ npm 11.17+（11.x）。Electron 安装由根 `postinstall` 显式执行 `install-electron`；本机代理环境下载时需要 `NODE_USE_ENV_PROXY=1`。镜像可用工具支持的 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 环境变量配置。

`package.json` 对指定版本的 builder/universal 直接 minimatch 依赖施加 11.0.9 窄范围补丁，未替换依赖旧 API 的其他消费者。359 个实际文件匹配结果升级前后一致，并已通过真实 Windows 打包。后续升级父包时须复核这些版本限定的 overrides。

## 产物与源码边界（0.6.5）

- Windows 手动分发原始目录：`release/windows-unsigned-manual/0.6.5-rXQsFZ/`，`release-manifest.json` 为 `unsigned-manual / github / manual-unsigned-release`，`passed: true`、`publishing: disabled`。安装版 121,820,397 bytes，SHA-256 `7edcf3f74bf85d14b3035066c35ce78e80d5743c27fe9a889b8784cd426e72bb`；便携版 110,851,180 bytes，SHA-256 `ea5b04707df673dd74efa064c3a7069527dc4042a564c298686b5a2102b1765b`。两件均为 0.6.5、`NotSigned`，无发布者身份背书。
- 本地 GitHub 发布目录：`release/github-update-0.6.5/`，包含两个平铺 `UNSIGNED-MANUAL.exe`、`latest.json`、`index.html`、`SHA256SUMS`。目录复制后重新核对摘要；目前清单只含 Windows，不分发 Debug APK。
- GitHub Android Debug 留档：`release/android-debug/LibreTV-Android-GitHub-0.6.5-DEBUG.apk`，8,477,887 bytes，SHA-256 `65c9803ab2ae8bf8779840c41339b783fcda1a29e3817058426a2d2a31107bb3`，实际包名 `io.github.weitestwei.libretv`、0.6.5 / 17、`debuggable=true`。报告：`github-0.6.5-inspection.json`。
- legacy Android Debug 留档：`release/android-debug/LibreTV-Android-Legacy-0.6.5-DEBUG.apk`，8,477,811 bytes，SHA-256 `2d21df6046681142eb03b6ffaea53ad03b557fc2717858d2eaca42ed1847e499`，实际包名 `com.libretv.mobile`、0.6.5 / 17。报告：`legacy-0.6.5-inspection.json`。
- 两个 APK 都使用 Android Debug 证书，仅用于开发/本地验证，不是正式发行签名。未读取、使用或变更工作区既有密钥；未提供外部发行凭据。本机 apksigner 验证 APK v2 签名与元数据，不证明正式发布证书所有权或构建可复现性。
- 当前 `out/` 由最终 Windows GitHub 手动构建生成，主进程包含固定 GitHub 更新地址和 manual 策略；当前 `android/app/build/outputs/apk/debug/app-debug.apk` 为 GitHub Debug 目标。
- 公开源码与 Pages 快照输出：`release/github-source-0.6.5/`，逐文件清单为 `upload-manifest.json`，静态站点位于 `docs/`；该目录用于本地审阅，未创建 Git 元数据或上传。截图证据在 `release/github-validation-0.6.5/`。
- 原有 0.6.4/0.6.3/0.6.2 文件保留为旧产物，不随源码更新；0.6.4 摘要仍见 `release/release-manifest-0.6.4.json` 和 `release/SHA256SUMS-0.6.4.txt`。

## 尚未验收

1. 0.6.3 曾在隔离模拟器（`apkroute-check-api36-x86-64`）上验证；0.6.5 本轮只执行离线 JVM、合成桥和两目标 Debug 构建检查，未安装到真机或模拟器。快速切集、后台锁屏、通知点击、MediaStore 实际 provider 行为与任务/进程重启恢复 E2E 仍待设备验收。
2. 真实源只验证了用户已选中的“电影侠线路发现 / 精品5”和《光阴之外》第1集；未遍历其他线路、清晰度或长时间连续播放。源站长期慢于码率、断网发生在未缓存区间、CDN 限速或媒体损坏时仍可能卡顿；离线与单集测试不证明“永不卡顿”。
3. 本轮 Electron Android-Web 合约烟测通过首页、搜索分页、源开关及负向故障注入，但它运行于桌面 Electron 的模拟 bridge，不验证 Android System WebView、原生 task 栈或真实手势/生命周期。
4. Android WebView 公共流拦截、FLV、Range/seek、切源和通知恢复仍需设备验收。主界面 `MIXED_CONTENT_NEVER_ALLOW` 可能在原生拦截前阻断直接 HTTP 图片/音乐，优先使用 HTTPS。Android FLV 不继承 LAN 例外。
5. 桌面浏览器直连在线 provider 的重定向由浏览器处理；不声称可检查中间跳转或执行主进程 DNS 固定。Android WebView 非 GET/HEAD 请求应走原生桥，直接请求会失败。
6. JS 超时会释放等待，但并非每种动作都立即取消原生工作；页面导航会退休旧任务并尽力中断 HTTP，已完成的数据写入或播放启动不提供事务回滚。
7. 正式外部签名构建、证书归属、已发布应用升级兼容性及安装/卸载验收未执行。本轮 Windows 包完成打包和元数据/签名分类检查，未执行安装/卸载、SmartScreen 或真实播放；此前隔离 profile 的真实播放记录属于 0.6.3。Android 本轮仅 Debug 签名，未签正式包、未发布。
8. 双端 `PlatformApi` 的完整运行时契约及覆盖率仍有后续工作；这轮只聚焦上述已复现的边界和回归。内部代理审计已完成但不是外部独立授权审计。设备 E2E、正式发行和独立审计未完成，因此不能据本轮离线门禁宣称达到 9.5/10。
9. 当前工作目录没有 Git 仓库元数据，无法检查提交 diff 或创建 Git commit；本轮未初始化仓库，也未提交代码。
10. 动态线路发现仍未对真实 TXT/DoH 引导域做端到端查询；前轮使用用户已保存的“精品5”线路验证搜索、详情和播放，0.6.4 本轮仅执行离线搜索回归，未重新访问真实线路。搜索依赖的匿名会话初始化会在每次进程首次搜索时产生一次 `user/anonymous` POST（无个人字段），令牌仅内存保存。
11. Windows 手动分发包未签名，首次运行可能触发 SmartScreen 提示，摘要与内嵌版本不能证明发布者身份；Android 留档包为 Debug，不可作为正式 APK 发行。Android 新包首次正式安装仍需外部新签名，后续持续沿用，并执行设备安装/升级验收。
12. 暂停期间继续缓存由核心回归覆盖；上一轮模拟器暂停测试因双击手势误判未生效，本轮未重新完成严格暂停设备验收。后台播放、锁屏和系统杀进程后的恢复也未验证。
13. 前轮真实源测试只读取搜索/详情/播放接口，未做账号、支付、凭据或写入操作；这不构成对源站长期可用性或内容授权范围的确认。
14. GitHub 更新地址已固定到发行构建，但 Releases/Pages 尚未部署；未执行线上检查、正式 APK 下载或系统覆盖升级。Windows 手动版只打开下载位置；Android Debug 不能跨正式证书覆盖，GitHub 新包使用独立数据目录。后续上线需要明确发布指令；Android 还需外部正式 APK 与批准的公开证书 SHA-256。当前工具及本次操作均未上传或发布。
