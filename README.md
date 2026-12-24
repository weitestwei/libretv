# LibreTV Desktop

Windows 桌面客户端（Electron + React + TypeScript）+ **安卓手机版**（原生 Kotlin + ExoPlayer），内置**影视 / 音乐双模式**。

聚合苹果CMS（采集站）公开接口进行**点播**，支持 **IPTV 直播**、跨源搜索聚合、换源播放、收藏、观看历史与秒级续播；音乐模式在 0.6.11 全面升级为**音乐工作室（Music Studio）**：全新青蓝/紫视觉与桌面双栏工作台、手机自适应布局，提供本地音乐库、歌单、收藏、最近播放、点击跳转的全屏歌词播放器、公共电台，以及参考 [RuiC-MusicDock](https://github.com/HRuiCcc/RuiC-MusicDock) 音源清单实现的 **11 源多源聚合搜索**（网易云 / 酷我 / QQ 音乐 / 酷狗 / 5sing / Jamendo / ccMixter / FMA 自由音乐档案 / Audius / Wikimedia Commons / Internet Archive）、Radio Browser 全球电台目录与可扩展的自定义音源。灵感与核心协议实现参考开源项目 [LibreSpark/LibreTV](https://github.com/LibreSpark/LibreTV)。

> ⚠️ **免责声明**：本软件不存储、不制作、不提供任何视频或音乐内容，仅为聚合客户端外壳。影视内容来自用户自行配置的第三方公开接口；音乐示例曲目来自 SoundHelix，商业平台（网易云、酷我、QQ 音乐、酷狗、5sing）仅聚合公开搜索结果用于在线试听，开放曲库来自 Audius 艺术家上传作品、Jamendo（经 Openverse `source=jamendo` 检索）、ccMixter、Free Music Archive、Openverse CC 曲库、Internet Archive 公共档案与 Wikimedia Commons 公有领域/CC 音频，另有 Radio Browser 公共电台目录；自定义音源由用户自行提供，本软件只读取其公开清单，不执行第三方脚本。精选电台为各电台公开直播流。其合法性与可用性由内容提供方负责，请遵守当地法律法规使用。

## 功能特性

- **影视 / 音乐双模式**：首页、桌面侧栏与安卓底部导航均可一键切换；音乐馆拥有独立首页、全屏 Now Playing、常驻迷你播放条与播放队列，路由切换不中断播放
- **本地音乐库**：导入 MP3 / FLAC / M4A / WAV / OGG 等音频，自动读取 ID3 / Vorbis 标签、内嵌封面与歌词；音频和封面存入 IndexedDB，歌单、收藏、最近播放、音量与播放位置本地持久化
- **沉浸式音乐播放器**：确定性渐变封面、黑胶旋转、逐句滚动歌词、纯 CSS 音柱、倍速、随机 / 列表 / 单曲循环、下一首播放、音量与进度拖动；桌面支持 Media Session 媒体键
- **公共电台**：内置 SomaFM、Radio Paradise、FIP、KEXP、RTHK、RFI 中文等 19 个精选直播流，支持添加自定义 mp3 / aac 电台，选中即播
- **在线音乐发现**：Audius 艺术家上传作品、Openverse CC 曲库、Internet Archive / Wikimedia 公共档案、Apple 官方试听，以及通过第三方 Meting 与 FLAC 聚合节点提供的搜索/榜单/音频解析；第三方节点不代表平台官方接口或授权，来源、可用性与权利须由使用者自行核验
- **真实首页榜单**：从各源分类接口拉取「最新更新 / 热门电影 / 热播剧集」，不支持的源自动退化为热词搜索；Hero 推荐位支持一键换片
- **Cinema Canvas 首页**：全出血沉浸 Hero、右侧源站优选卡、焦点影片胶囊切换、跨源续播进度、自适应继续观看网格、榜单海报墙（序号 + 源数 + 最快源）
- **窗口自由缩放**：窗口可从 400×300 拉到任意大屏；窄窗自动把 204px 侧栏收成 62px 图标栏、压缩导航间距、播放器选集改为右侧浮层，海报墙 3→7 列逐级自适应，最大化状态与系统双击/贴边操作同步
- **摸鱼模式（隐私与应急）**：桌面端全局老板键，一键切换 Excel / VS Code / Outlook / Word 四套可交互伪装界面，或让窗口从屏幕、任务栏和 Alt-Tab 直接消失；进入时主进程先静音、再暂停并强制保存进度，退出恢复播放/全屏/窗口状态；支持防截屏、失焦静音、托盘兜底和快捷键冲突提示
- **发现页**：电影/剧集/综艺/动漫/纪录片分类 × 年份 × 排序（最热/最新/评分），触底自动加载
- **跨源聚合搜索**：快速源返回即显示卡片，整轮共享最多 6 秒预算；同词同页复用在途请求与 30 秒有界缓存，换关键词取消旧查询；同名影片自动合并，支持搜索历史/热词、来源筛选、年份排序和按真实页数加载
- **本地流媒体代理**：内置 127.0.0.1 本地代理，自动携带源站 Referer/UA 解决防盗链；m3u8 全部内链（子列表/分片/密钥）自动改写；支持 Range 透传拖进度条
- **详情页换源与续播**：内联播放线路矩阵（不再藏在弹窗里）、图文选集卡、当前集高亮、剧集搜索、相关推荐；从上次线路/集数继续播放，支持一键查找同名影片的其他来源
- **完整播放器**：ArtPlayer + hls.js（HLS）/ mpegts.js（FLV），倍速、快捷键、自动连播、下一集、桌面选集侧栏
- **安卓原生播放器**：ExoPlayer 自定义控制层，选集面板/线路切换、自动连播、倍速、字幕轨、锁屏、画中画、双击快退快进、左右拖动进度、左侧亮度/右侧音量手势、退出秒级回写
- **IPTV 直播**：M3U/M3U8 订阅解析、分组浏览、频道搜索、收藏频道、同名频道跨源合并、最近观看、手动添加频道，HLS + HTTP-FLV 播放；桌面/手机双布局，新增 LIVE 焦点卡与频道墙
- **收藏 / 历史 / 续播**：本地持久化，秒级续播；按线路和集名对齐新详情，冷启动等待设置后恢复进度，地址失效时刷新详情重试；Android 原生播放器保存当前集和位置以便任务重建
- **在线更新（0.6.5）**：设置中检查版本、查看更新说明、下载进度、取消与重试；GitHub 发行版固定读取 Pages 清单，从 Releases 下载。Windows 手动版校验大小、SHA-256 和内嵌版本后打开下载位置；Android 校验包名、版本与签名连续性，再交给系统安装器
- **源管理**：点播源增删改/启停/排序/单源或全部测活（延迟 + 可用性）、Referer/UA 覆盖，支持导入 TVBox 配置 JSON、LibreTV-SourceList JSON、纯数组、内嵌 M3U 列表，自动按地址去重
- **深色影院感 UI**：CSS 变量主题、4 套强调色（星蓝/青碧/暮紫/玫红）、全出血巨幕、毛玻璃面板、骨架屏、统一 Toast 队列；设置页提供外观/播放/性能/数据管理
- **桌面外壳**：204px 分组侧栏（窄窗自动收为图标栏）+ 顶部命令搜索（Ctrl+K）+ 真实源状态卡；底部窗口状态栏显示聚合源与快捷键；设置页内置「隐私与应急」控制台
- **大屏 / 遥控器**：电视 UA 自动启用大屏布局，设置中可独立开关电视布局与焦点导航；大屏使用完整侧栏标签、更大的文字/海报/选集按钮、屏幕安全边距和居中来源弹层，普通 Android 手机保留触屏布局。方向键在侧栏、海报网格、横向片单和弹层间移动，Enter 确认、Esc 返回；桌面播放页 ←/→ 快退快进 10 秒、Enter 播放暂停、↑/↓ 进入控制栏、Esc 关闭选集/返回，直播页同样支持返回与控制栏焦点；Android 原生播放器支持遥控焦点框、左右快进/快退、菜单键选集、返回键依次关闭面板/解锁/收起控件/退出，网页弹层同时响应手机实体返回键；Android TV 提供 Leanback 启动入口、TV banner 和无触摸屏声明，电视桌面可直接启动
- **安卓移动端**：悬浮玻璃 Dock、全出血手机 Hero、详情页内联测速选源与底部续播栏、「我的」真实摘要与快捷入口、主题色圆点切换
- **后台播放（像腾讯视频一样）**：安卓端视频与音乐共用一套前台服务 + MediaSession，切后台 / 锁屏继续出声，通知栏、锁屏、蓝牙耳机、线控提供播放 / 暂停 / 上一集下一集 / 拖动控制；配套音频焦点（来电自动暂停）、WakeLock / WifiLock 保活、Android 13+ 通知权限申请，桌面端音乐仍用系统 Media Session 媒体键
- **持续缓存本集（0.6.3）**：桌面和 Android 对普通 HLS 点播使用独立磁盘队列，播放或暂停时继续下载后续分片，空间与带宽允许时推进至片尾；前台播放和拖动目标优先，已下载内容不因短暂重试而清空。设置可关闭或调整磁盘额度，播放器显示连续已缓存终点。
- **网络与缓存优化**：OkHttp 连接池复用 TCP/TLS；海报、目录缓存与视频分片缓存分别管理；CMS 详情复用在途请求，首页快照与分类结果按 TTL 缓存，弱源冷却避免拖慢聚合页。

本轮工程检查结果、产物与源码快照边界、未完成的设备/正式发布验收见 [QUALITY_CHECKS.md](QUALITY_CHECKS.md)。

## 快速开始

### 环境要求

- Windows 10/11
- [Node.js](https://nodejs.org/) 24.19+（24.x 开发环境）与 npm 11.17+（11.x）；以 `package.json` 的 `engines` 为准

### 开发运行

```bash
npm install
npm run dev
```

### 构建安装包

```bash
npm run build:win          # 本地未签名测试包，文件名明确标注 UNSIGNED-TEST
npm run build:win:github   # GitHub 手动分发包，UNSIGNED-MANUAL；固定更新地址
npm run build:win:release  # 正式签名包，须先通过受控环境提供外部签名凭据
```

三条命令均不自动发布。测试包位于 `release/windows-test/`；GitHub 手动包位于 `release/windows-unsigned-manual/`；正式签名包位于 `release/windows-signed/`，每次使用独立目录并生成 NSIS 安装版、免安装版、摘要与校验报告。手动分发模式保留正确的 0.6.11 版本资源，但没有发布者签名；正式模式缺少外部凭据时会在打包前失败，签名或嵌入版本不符也会失败。

`node scripts/build-windows.mjs --release --check` 可只检查正式构建前置条件；`node scripts/verify-release.mjs --signed <安装包或APK路径>` 可检查已有产物。校验报告记录本机观察到的摘要、版本和证书信息，不证明证书属于获准发布方，也不证明构建可复现。

0.6.11 下载与源码：

- [Windows 手动安装版](https://github.com/weitestwei/libretv/releases/download/v0.6.11/LibreTV-Setup-0.6.11-windows-x64-UNSIGNED-MANUAL.exe) · [便携版](https://github.com/weitestwei/libretv/releases/download/v0.6.11/LibreTV-Portable-0.6.11-windows-x64-UNSIGNED-MANUAL.exe)
- [Android 正式版 APK](https://github.com/weitestwei/libretv/releases/download/v0.6.11/LibreTV-0.6.11-android-universal.apk)（独立发布密钥签名）
- [下载页](https://weitestwei.github.io/libretv/) · [更新清单](https://weitestwei.github.io/libretv/latest.json) · [SHA-256](https://weitestwei.github.io/libretv/SHA256SUMS)
- [版本源码](https://github.com/weitestwei/libretv/tree/v0.6.11) · [工程验证](QUALITY_CHECKS.md)

Windows 两件为 `NotSigned / UNSIGNED-MANUAL`，需手动安装。Android 正式版使用独立发布密钥签名；已安装同包名 Debug 测试版的设备需先卸载测试版（数据会清空）再安装正式版，之后可在线升级。历史本地安装包保存在工作区 `release/`，不包含在公开源码中。

### GitHub 发布与应用内更新（0.6.11）

GitHub 仓库为 [`weitestwei/libretv`](https://github.com/weitestwei/libretv)。发行构建固定读取 `https://weitestwei.github.io/libretv/latest.json`，安装包链接指向 GitHub Releases 的 `v0.6.11` 附件；Pages 使用 `main/docs` 托管静态下载页、版本清单和 SHA-256。下载入口见 [GitHub Releases](https://github.com/weitestwei/libretv/releases/tag/v0.6.11) 与 [下载页](https://weitestwei.github.io/libretv/)。Android 正式 APK 已随本版本提供并加入清单；更新检查会按包名、版本代码、Debug 类型和签名连续性校验安装包。

设置 → 在线更新可检查版本、查看说明、下载、取消和重试。启动 12 秒后自动检查一次，发现新版后提示到设置下载。旧正式版没有此发行渠道，首次需手动安装新版。

- **Windows GitHub 手动版**：校验大小、SHA-256、内嵌版本及可接受的签名状态；下载到 `Downloads/LibreTV-updates` 后，原生确认窗口再次核验文件并打开下载位置，由用户运行安装包。应用不执行 EXE、不自动退出。`UNSIGNED-MANUAL` 没有发布者签名，摘要校验不能证明发布者身份，首次运行可能显示 SmartScreen 提示。
- **Android GitHub 版**：显示名“LibreTV GitHub”，包名 `io.github.weitestwei.libretv`；与旧 `com.libretv.mobile` 并行安装。旧应用和数据保留，新版有独立数据目录，首次收藏、历史和设置为空，当前没有自动迁移。以后更新必须沿用同一新签名；原生检查包名、版本、Debug 类型及签名连续性，再经 FileProvider 交给系统安装器。需要允许此来源安装时，系统授权返回后再次点击安装。同包名的 Debug 测试版无法被独立正式签名覆盖；首次安装正式版前需自行卸载测试版，其数据会清空。
- **通用签名构建**：默认 `signed` 策略继续验证 Windows Authenticode 与当前应用签名身份，确认后保存退出并启动安装程序；便携版只打开下载位置。通用构建仍接受构建期 HTTPS `LIBRETV_UPDATE_URL`，Android 支持 `-PupdateUrl=...`。GitHub 构建固定渠道，页面和远端清单不能选择信任模式、安装路径或授权局域网。

先生成 Windows 手动分发包，再用它的报告准备本地发布目录（尖括号为真实路径）：

```text
npm run build:win:github
npm run release:prepare-update -- --windows-mode unsigned-manual --distribution github --report <Windows手动包目录/release-manifest.json> --windows-installer <UNSIGNED-MANUAL安装版.exe> --windows-portable <UNSIGNED-MANUAL便携版.exe> --base-url https://github.com/weitestwei/libretv/releases/download/v0.6.11/ --output <新的本地目录> --notes-file <更新说明.txt>
npm run release:prepare-github-source -- --output <新的源码目录> --site <上述发布目录>
```

发布工具重新核验实际文件、摘要、版本和报告分类，生成平铺的 EXE、`latest.json`、`SHA256SUMS`、`index.html`。源码工具复制公开源码、LICENSE 和公开 Gradle 默认值，将静态文件放入 `docs/`，生成逐文件 `upload-manifest.json`；排除密钥、环境/本地配置、依赖、构建目录和二进制安装包，不读取本地 `gradle.properties`。两者均不执行 git、签名、上传或发布。部署时，Releases 上传平铺安装包附件，Pages 发布 `docs`，安装包可用后再更新清单。

Android 正式 APK 准备好后，增加 `--android-apk <正式APK.apk> --report <Android正式报告.json> --android-signer-sha256 <批准的公开证书SHA256>`（`--report` 支持重复传入 Windows 与 Android 两份报告）。必须是目标包名、0.6.11 / 23、非 Debug 类型与获准公开指纹；工具拒绝 Debug、旧 `UNSIGNED-TEST`、inspect 报告及版本不符。Windows 手动模式可以先生成仅含 Windows 的清单，不填占位 APK。

原通用双端签名路径保留：省略 `--windows-mode`，提供两端 signed 报告、两端安装包、`--windows-signer-sha256`、`--android-signer-sha256` 和实际 HTTPS `--base-url`。此路径生成 `artifacts/` 目录，缺少正式签名不会降级为手动分发。

`npm run preview:offline -- --manual-update-preview` 启动仅本机可访问的合成更新预览；默认 `npm run preview:offline` 预览 Android 安装入口。均不下载或运行安装包，画面中的 0.6.11 是合成版本。真实站点、系统安装和旧版到新版的设备升级仍需另行验收。

大屏布局可先运行 `npm run build:android:web`，再运行 `npm run preview:offline -- --tv-preview`：该本机预览模拟电视 UA，可检查自动侧栏、字号和屏幕安全边距，不代表真实 Android TV 设备验收。桌面离线预览 `node scripts/renderer-smoke-server.mjs` 的页面支持 `?fixture-tv=1` 模拟相同电视标记。

### 摸鱼模式（隐私与应急）

设置 → 隐私与应急 → 开启后生效：

- `Ctrl+Alt+M` — 伪装 / 恢复（默认 Excel 经营报表）
- `Ctrl+Alt+Shift+M` — 紧急隐身 / 恢复（窗口从屏幕、任务栏、Alt-Tab 消失）
- 伪装模板：Excel、VS Code、Outlook、Word；界面可点击、可拖动，不是静态截图
- 进入时先由主进程静音，再暂停播放并强制保存进度；退出时按设置恢复播放位置、全屏与窗口状态
- 伪装时任务栏/Alt-Tab 隐藏、窗口标题与图标替换；可选防截屏（Windows 10 2004+）和托盘兜底
- 快捷键支持录制与冲突提示；录制期间会临时挂起全局快捷键，避免误触发

> 受系统限制，无法隐藏任务管理器中的进程名，也无法保证所有录屏工具都被防截屏覆盖；请遵守所在公司的制度与当地法律法规。

### 音乐模式

- **切换**：影视首页左上角「影视 / 音乐」胶囊，或桌面侧栏、安卓底部导航的「音乐」入口
- **音乐舞台（0.6.11 重设计）**：全新 `.music-studio` 主题（天青 → 紫罗兰渐变与毛玻璃面板，同时兼容 Android `data-platform` 下旧主题变量覆盖）、顶部音乐导航胶囊与快速搜索框、舞台 Hero（黑胶旋转与实时歌词继续聆听卡）、音源广场分组卡片、精选歌单 / 最近播放 / 全球电台、右侧「开放曲库整曲即听」与「网易云流行榜」双推荐栏
- **多源聚合搜索（发现页）**：支持「多源聚合 / 开放整曲 / 网易云流行」三种视图。在聚合视图可同时勾选多个音源，并发搜索、**逐源流式返回**（哪个源先返回先展示，不等最慢节点），单源 12 秒超时隔离并显示「不可用」与耗时，单源异常不影响其余源；结果自动重排（标题精确匹配加权、翻唱/伴奏/cover 降权、同分无损优先），支持按「全部 / 开放整曲 / FLAC 标签 / 可下载 CC / 商业试听」筛选和「智能 / 音质 / 时长」排序；曲目标注来源色点、FLAC/SQ 音质、CC 许可与试听徽标；网易云视图内置热歌/飙升/新歌/原创四个榜单
- **统一懒解析**：酷我、QQ 音乐、酷狗、5sing 等商业源的 vkey / CDN 播放地址有时效，搜索不预存短效直链，首次播放时按 ID 实时解析并支持切换曲目立即中止在途请求；FMA 在播放/下载时抓曲目页解析 `fileUrl`；网易云优先公开聚合节点并带官方接口补充，歌词优先本音源、缺失时按标题与时长（差 ≤ 8 秒）跨源匹配网易云歌词
- **自定义音源**：多源搜索页新增「自定义音源」面板，支持导入、同步、删除 JSON 曲目清单、M3U / PLS 播放列表、RSS / Atom 播客源，导入后曲目直接进入音乐库可在线播放与收藏；只读取声明式数据、不执行第三方脚本，仅读取声明式清单
- **我的音乐**：导入本地音乐、添加网络歌曲、新建歌单；歌曲 / 歌单 / 收藏 / 最近四个视图，支持搜索、播放全部与随机播放；在线曲目带「在线 / 试听 / CC / ARCHIVE / WIKI」标识
- **电台**：19 个精选公共电台（含香港 RTHK、法国 RFI 中文、FIP 爵士/律动/电子、France Musique 等）+ Radio Browser 全球目录；按国家/风格筛选、搜索名称、换一批，只保留 HTTPS 且可直接播放的 MP3/AAC/OGG 流
- **全屏播放器**：圆盘黑胶（修正旧样式圆角覆盖导致的方盘旋转问题）+ 封面模糊氛围与深色遮罩、逐句歌词滚动并**支持点击歌词行跳转播放位置**、进度与音量、倍速、收藏、队列；在线曲目显示来源、FLAC/SQ/CC 许可与「30 秒试听」标识；桌面底部迷你播放条在歌手行同步滚动当前歌词句并显示音质徽标；矮窗口 / 手机横屏自动切换紧凑布局
- **数据位置**：音频与封面 Blob 在 IndexedDB（`libretv-music`），歌单、收藏、播放位置与在线曲目元数据在 localStorage（`libretv.music.v1`），自定义音源配置在 `libretv.music.sources.v1`；在线曲目只保存元数据与直链，不缓存音频；卸载应用或清除站点数据会一并删除
- **示例内容**：12 首 SoundHelix 公共示例曲目 + 19 个精选公共电台，首次打开即可试听；可随时删除或替换为自己的本地音乐
- **安卓后台播放**：视频与音乐均支持像腾讯视频那样切后台 / 锁屏继续播放，由原生前台服务 + MediaSession 提供通知栏 / 锁屏 / 蓝牙耳机 / 线控控制，来电自动暂停、WakeLock / WifiLock 保活；首次启动会申请 Android 13+ 通知权限

#### 在线音源与合规边界（0.6.11 MusicDock 源体系）

聚合搜索注册表共 **11 个音源**，默认开启 8 个（与 MusicDock 默认策略对齐），QQ 音乐、酷狗与 Internet Archive 可在音源选择器中手动开启：

| 来源 | 搜索 / 歌词 | 下载与许可 | 默认开关 | 说明 |
| --- | --- | --- | --- | --- |
| 网易云音乐 | 官方公开搜索（回退 Meting 公共节点）/ 官方歌词 + 网易云跨源兜底 | 仅试听，不提供下载 | 开 | 商业曲库；未登录或会员曲目可能只返回试听时长或不返回地址；音质按上游返回为准 |
| 酷我音乐 | 公开搜索接口 / 公开歌词接口 | 仅试听，不提供下载 | 开 | 解析依次尝试 FLAC（若声明）→ 320K → 128K，返回格式与实际容器按魔数处理 |
| 5sing 原创 | 公开搜索 / 动态歌词 | 仅试听，不提供下载 | 开 | 原创 / 翻唱 / 伴奏（区分 yc/fc/bz 类型） |
| Audius | 公开 Discovery API / 跨源歌词兜底 | 仅当艺术家开启下载（`downloadable`）时允许 | 开 | 独立音乐整曲，艺术家自主上传 |
| ccMixter | 公开查询 API / 跨源歌词兜底 | 允许下载，逐首标注 CC 许可 | 开 | 含 FLAC / MP3 直链选项，多为署名或非商业授权 |
| FMA 自由音乐档案 | 搜索页内嵌 `data-track-info` / 跨源歌词兜底 | 允许下载，须核对曲目页许可 | 开 | HTML 实体解码与内嵌 JSON 解析，显式 HTML Accept 避免误走 API 参数校验；部分曲含 FLAC |
| Jamendo | 经 Openverse 公共音频 API 限定 `source=jamendo` | 允许下载，按返回的 CC 许可执行 | 开 | 不使用易失效的私有签名头；曲库作者与 CC 许可证类型随曲目展示 |
| Wikimedia Commons | 公开 MediaWiki API | 允许下载（公有领域 / CC） | 开 | 过滤非音频与超过 45MB 的文件 |
| QQ 音乐 | 公开搜索 / 公开歌词 | 仅试听，不提供下载 | 关 | vkey 接口按 FLAC → M800 → M500 降级，未开放/会员曲明确报错 |
| 酷狗音乐 | 公开搜索 / 跨源歌词兜底 | 仅试听，不提供下载 | 关 | 移动端公开接口，付费/会员曲明确报错 |
| Internet Archive | 公开 Advanced Search + Metadata API | 允许下载（公有领域 / 开放授权档案） | 关 | 播放时解析条目音频文件；完整条目可跳转档案页 |
| 保留入口 | 自定义清单 / 用户直链 / Radio Browser / 精选电台 | 自定义清单与直链由用户确认权利 | 独立模块 | 底层保留 Apple iTunes 30 秒试听适配，但不再作为多源搜索主入口 |

- **下载边界**：商业平台（网易云、酷我、QQ、酷狗、5sing）与旧第三方无损解析源一律禁止下载保存；CC / 公有领域来源按曲目展示许可证（如 CC BY、CC BY-NC-ND 等），下载后请遵守署名、非商业或禁止改编等具体条款。下载完成后写入 IndexedDB 本地曲库供离线播放，桌面也可在「更多操作」中另存为系统文件
- **下载真实性校验**：原生下载通道遇到 HTML / JSON 错误页或小于 16KB 的响应直接拒绝；音频容器魔数（`fLaC` / `ID3` / `OggS` / `RIFF` / `ftyp` 等）优先于 Content-Type 判定真实扩展名并修正文件名后缀；下载后用音频解码元数据核对真实时长，低于标称时长阈值或疑似低码率试听片段自动丢弃
- **受控原生网络桥（SSR F / 局域网红线）**：新增桌面 `music:request` / `music:probe-audio`（`src/main/music-http.ts`）与 Android `music.request` / `music.probeAudio`（复用 `NetworkPolicy.callFactory`）。仅允许 HTTP/HTTPS 公网目标：每次请求与每一跳重定向都做全量 DNS 公网地址校验（拒绝回环、RFC1918、ULA、链路本地与保留段），跨源跳转清除站点 Referer/Origin/签名头；请求头仅放行白名单（Referer/Origin/User-Agent/Accept/Range/X-Requested-With/X-Jam-Version/X-Jam-Call），**不允许页面传入 Cookie 或 Authorization**；桌面音乐请求使用独立的内存 Session 隔离 Cookie，并与主窗口会话 Cookie 不互通；原生响应按字节上限流式限量读取。新源音源搜索优先走该受控桥（绕过渲染层 CORS），不支持该新方法的宿主仅在「未注册 handler」时降级，遇到真实网络策略错误绝不绕过重试
- 在线目录请求按 provider 设置总时限、响应体上限、内存缓存与取消；Radio Browser 在镜像间回退。自定义接口的浏览器请求拒绝跨源重定向，原生请求逐平台执行公网网络策略
- 桌面主进程其余 CMS/直播/代理请求沿用 `fetchWithTimeout` 的 HTTP(S) 校验、全量 DNS 校验及 IP 固定。局域网例外仍须在「源管理」中逐源显式勾选，只覆盖该源的协议、主机和端口，跨源跳转不再传递
- Android 原生 HTTP 对所有 DNS 结果和每跳重定向执行地址校验并固定已验证的解析结果；CMS、IPTV、解析器、ExoPlayer 与音乐源请求共享默认拒绝内网的规则。桥接工作绑定已提交的可信主文档；导航会清理排队任务、回调和票据
- 在线曲目持久化有上限（最近 200 首 + 收藏/歌单/队列/最近播放引用）并做字段白名单清洗；持久化只保存长期稳定的 ID、许可与 `providerMeta`，不把短效 vkey/CDN 直链写进长期曲库元数据
- 网络不可达或地区限制时，多源搜索会保留成功音源的结果并标出不可用源；若全部所选源失败则显示可重试错误态，不影响本地音乐与示例曲目

#### 自定义音源格式

在多源搜索页点击「自定义音源」可导入清单（自动识别或手动指定 JSON / M3U / PLS / RSS 格式）；音乐库的「添加网络歌曲」可单独添加一条音频直链。JSON 清单示例：

```json
{
  "name": "我的公开曲库",
  "tracks": [
    {
      "title": "曲名",
      "artist": "作者",
      "url": "https://example.com/song.mp3",
      "cover": "https://example.com/cover.jpg",
      "duration": 240
    }
  ]
}
```

- JSON 也接受根数组，或 `songs` / `data` / `data.tracks` 字段；单曲至少需要 `title` 与 `http(s)` `url`，`duration` 单位为秒
- M3U / PLS 使用标准播放列表语法，支持 `#EXTINF`、`FileN`、`TitleN`、`LengthN`，相对地址会按音源地址补全
- RSS / Atom 读取音频 `enclosure`（也兼容 `media:content` 与 `link rel="enclosure"`），播客节目会作为曲目导入
- 刷新音源会用最新清单替换该音源的曲目；URL 不变的曲目会保留 ID，因此收藏与歌单不会丢失

> 音乐模式包含第三方 Meting/网易云与 FLAC 聚合节点适配，客户端无法核验这些节点的上游实现、内容授权或音质。请导入你有权播放的音频，并核验每个在线来源与作品的使用条件；搜索可见或技术上可播放不代表获得播放、复制或下载许可。

### 安卓版构建

安卓版是独立工程（`android/`，Kotlin + WebView + ExoPlayer），复用同一套 React 界面（移动端底部导航适配）。

环境要求：JDK 17+、Android SDK（platform 36）、Gradle（工程自带 wrapper）。

```bash
npm run build:android          # legacy Debug：fresh Web、构建并检查包名/版本/Debug证书
npm run build:android:github   # GitHub 并行包 Debug，固定更新地址；仅本地测试
npm run build:android:release -- --distribution github  # 仅由外部受控环境执行的正式签名构建
```

Debug 产物：`android/app/build/outputs/apk/debug/app-debug.apk`。新的正式构建会复制到 `release/android-signed/` 的独立目录并生成校验报告。

工作区已有的 `release/LibreTV-Android-0.6.2.apk` 属于此前构建：包内签名可验证不等于已确认其发布证书由获准发布方控制，也不包含本轮尚未重新发布的源码改动；请勿将旧安装包视为本轮验收结果。

连接手机或启动模拟器后：

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

**架构说明**：界面层复用 React（WebView 内运行），原生 Kotlin 负责 CMS 请求/聚合/持久化与播放，视频由 ExoPlayer 播放（HLS/MP4 原生硬解、AES-128 加密片源、自定义 Referer/UA；公共 FLV 直播由受原生网络策略约束的 WebView + mpegts.js 兜底）。JS 与原生通过校验 origin/main-frame 的 `WebMessageListener` 通道握手，异步结果经原始文档专属 reply proxy 返回；旧文档不能调用或接收新文档的结果，WebView 版本不支持该通道时会提示更新。播放解析签发短时一次性票据，启动播放器时复验保存源和授权版本。界面资源由 `WebViewAssetLoader` 以虚拟 https 域名提供，安全区由原生注入 CSS 变量适配。

音乐模块完全在渲染层实现（`HTMLAudioElement` + IndexedDB + localStorage），桌面与安卓共用同一套界面和播放引擎；安卓端通过 `music.background` 桥开关，在音乐播放时保持 WebView 运行，暂停后恢复系统默认的 `onPause` 行为。视频（ExoPlayer）与音乐（WebView `HTMLAudioElement`）的后台播放由统一前台服务 `PlaybackService` + 原生 `MediaSession` 接管：控制命令经 `PlaybackController` 总线转发，通知栏 / 锁屏 / 蓝牙耳机 / 线控都能控制，配合音频焦点、WakeLock / WifiLock 与 Android 13+ 通知权限实现持续播放。本地音乐导入使用系统文件选择器（`OpenMultipleDocuments`），音频文件不会上传到任何服务器。MusicDock 源体系的适配器集中在 `src/renderer/src/music/providers/`（11 源独立模块、宽松单引号 JSON 状态机解析器、HTML 实体解码、音质归一化与重排、单源超时隔离聚合、跨源歌词匹配）与 `useProviderSearch.ts`（逐源更新状态的 React hook）；公开曲库目录与自定义清单保留在 `online.ts` / `useOnline.ts` / `sources.ts`；统一播放解析在 `src/renderer/src/state/music.ts` 按 provider 分发；自定义音源解析在 `sources.ts`，桌面通过 `music:fetch-text` IPC、安卓通过 `music.fetchText` 原生桥读取清单，避开 WebView 的 CORS 限制。

**正式签名的外部准备**：新 GitHub 包应从首次正式发行起使用独立密钥并长期保管。请在工作区外、由发布者控制的环境创建并备份，勿把密钥或密码发送到聊天、放入仓库或交由自动验证读取。可在外部终端交互执行以下命令；密码仅在终端提示时输入，路径需先准备且目标文件应不存在：

```powershell
keytool -genkeypair -v -keystore 'D:\LibreTV-private\libretv-github.jks' -alias libretv-github -keyalg RSA -keysize 3072 -validity 10000
keytool -list -v -keystore 'D:\LibreTV-private\libretv-github.jks' -alias libretv-github
```

后者显示可公开的证书 SHA-256，供用户核对并批准。密钥和密码应分别备份；丢失密钥通常意味着无法为该包名继续覆盖升级。上述命令仅为操作说明，正式签名由发布者在其控制的环境执行。

在外部受控构建环境注入 `LIBRETV_RELEASE_STORE_FILE`、`LIBRETV_RELEASE_STORE_PASSWORD`、`LIBRETV_RELEASE_KEY_ALIAS`、`LIBRETV_RELEASE_KEY_PASSWORD` 后，执行 `npm run build:android:release -- --distribution github`；也可由现有受控 Gradle 流程提供对应 `-Prelease...` 属性。不要把密码写进命令行、公开配置或提交记录。缺少配置时 Release 构建失败；不得使用仓库演示 keystore 或开发 Debug 密钥。

此前构建的 0.6.2 文件 SHA-256（这些文件不会随源码优化自动更新；已有 Windows 安装包/免安装版未签名）：

```
e1d12eda00614916f989aeee59ccef5e9bee529b0b9c68a8dc5e23b00ece5651  LibreTV-Android-0.6.2.apk
286814b17ae1154c159b911db0277e2fa8b1d8b5a74ef33dc9503a750a00425a  LibreTV Desktop-Setup-0.6.2.exe
b49152ee1f45773089ca0665a1c607df24a4ec4dd1201152ad7c4ded6807d8e0  LibreTV Desktop-Portable-0.6.2.exe
```

### 测试

```bash
npm run verify -- --desktop-only # 类型、离线测试、桌面生产构建；Android 明确跳过
npm run verify                 # 上述检查 + fresh Android Web、legacy Debug 单测/APK inspect
npm run verify:github          # 同一门禁，Android 目标为 GitHub 并行包
npm test                       # 默认离线单元测试（必须可重复）
npm run test:integration       # 显式运行真实网络集成测试（依赖外部源可用）
npm run typecheck              # TypeScript 类型检查
npm run test:android            # Android 默认 JVM 单测（离线）
npm run test:android:integration  # 显式附加 Android 真实网络测试
npm run test:android:e2e        # 模拟器端到端：首页/发现/默认源/测活/搜索/原生播放/进度回写
node scripts/android-web-smoke.cjs # 桌面 Electron + 合成 bridge 的离线 UI 合约烟测，不是设备 E2E
```

  - Android 默认测试在无网络环境下应通过；显式网络测试依赖第三方源，失败应按源站超时/403 如实处理，不作为离线门禁。


界面截图脚本（CMS 数据使用 mock；在线发现 / 电台目录会访问真实公开接口）：
- `npx electron scripts/desktop-ui-shots.cjs` → `release/desktop-ui/`（桌面端 mock 数据全页面截图，含 1920/1100/900/720/560/480/400 多尺寸自适应与横向溢出检查、音乐馆/曲库/电台/全屏播放器 `30-music-*.png`、全球电台目录 `38-music-radio-directory.png`、在线发现 `39-music-discover.png` / `40-music-discover-itunes.png` / `41-music-discover-openverse.png` / `42-music-discover-archive.png` / `43-music-discover-wikimedia.png`、添加音源弹窗 `44-music-add-source.png`，以及四套摸鱼伪装界面 `25-stealth-*.png`）
- `npx electron scripts/online-playback-check.cjs` → `release/desktop-ui/`（检查 0.6.11 多源开放曲库聚合搜索、网易云流行入口与公共电台：开放源要求真实音频时间推进，商业源与电台默认报告外部 CDN 可达性并截图，设置 `LIBRETV_STRICT_COMMERCIAL=1` / `LIBRETV_STRICT_RADIO=1` 可要求全部严格推进）
- `npx electron scripts/mobile-ui-preview.cjs` → `release/android-ui/`（无需模拟器，Electron 以手机尺寸加载 Android Web 构建并注入 NativeBridge mock；含 `11-music-*.png` 音乐页面截图与 `16-22` 在线发现/电台目录/添加音源截图）
- `node scripts/android-ui-shots.cjs` → `release/android-ui/`（连接已安装的 debug 包逐页截图）

### 持续缓存与卡顿处理

在「设置 → 播放」开启「持续缓存本集」（默认开启）。默认视频磁盘额度为 4 GiB，可选 256 MiB 至 16 GiB，并为设备保留至少 512 MiB 空闲空间。暂停播放后后台仍会向前下载；切集、切线路或退出播放时停止旧任务。设置中的缓存统计包含视频占用，「清空缓存」也会清理视频分片。

完整分片写入磁盘后才计为命中；播放器显示的「已缓存至」是从当前观看位置起连续可用的终点，不是已下载文件总数。后台最多同时下载两片，优先当前片、解密密钥与初始化段，拖动后优先新位置。达到额度时先回收已播放内容，再暂停更远内容的预取，随播放推进恢复。

该功能用于普通 HLS 点播，不对直播承诺整集缓存，也不把暂未支持的字节范围等结构算作完整缓存。带宽持续低于视频码率、未缓存区间断网、失效签名或媒体损坏仍可能导致等待；可暂停一会儿，观察缓存终点是否继续推进。它是播放缓存，不是跨重启的离线下载管理器。

实现参考了用户提供 APK 中实际启用的 Exo 磁盘缓存与最高 300 秒播放缓冲；APK 未发现独立整集下载调度证据，本项目的持续队列另行实现。播放器内存缓冲保持有限，整集内容不会堆入内存。

### 通道诊断（排查"高清源卡顿"）

```bash
npm run bench:channel          # 各源单连接吞吐 / N 路并发聚合 / 冷连接 TTFB / 本机链路参考
npm run bench:blueray          # 高码率线路连续拉 40+ 分片：抖动分位、最慢分片、缓冲轨迹、跳转延迟
npm run bench:source           # 源站横评：起播 TTFB / 真实码率 / 倍数 / 卡片（找「好站源」）
npm run bench:line             # 线路级横评：同一部片对比各源指定线路的中位倍数与卡率
```

判读方式：`倍数 = 单连接吞吐 ÷ 线路实际码率`。`<1` 必卡，`1~2` 一有抖动就卡，`>3` 流畅；`放大 = 并发聚合 ÷ 单连接`，接近 1 说明源站按 IP 限速（多开连接没用），远大于 1 说明瓶颈在你自己的带宽。卡顿具有时段性：同一线路晚高峰与白天可差 3~5 倍，**请在卡的那一刻跑一次**才有意义。

## 使用说明

### 添加点播源

1. 打开「**源管理**」→「点播源」→「+ 添加点播源」
2. 填入苹果CMS 采集接口地址，形如：`https://example.com/api.php/provide/vod`
3. 若站点校验防盗链，在「Referer」中填该站首页地址
4. 保存后可点「测活」验证连通性与延迟

桌面与 Android 的自建 CMS / IPTV 位于局域网时，可在相应源的手动编辑表单勾选「允许此源的局域网访问」。授权只覆盖 URL 的协议、主机和端口，并仅放行 RFC1918 IPv4 / ULA IPv6；localhost、回环、链路本地、组播及保留地址仍拒绝。订阅导入不会自动授权。更换协议、主机或端口后，请先保存，再重新编辑授权；关闭授权、停用或删除源会撤销相关活动播放授权。

同源播放列表与分片可使用授权；不同源的跳转、播放地址、预取和远端列表不能把权限带到内网。若自建媒体使用另一个局域网 origin，须把该实际媒体列表配置为独立直播源、授权并从该源选择频道；给另一个源授权不会放行原 CMS 返回的跨源地址。Android 还会检查直播列表是否由当前授权版本同源拉取，旧缓存和公共跳转产生的列表不能取得内网权限。Android FLV、通知封面、普通 WebView 图片/音频保持公共访问，不继承 CMS/IPTV 的局域网例外。主界面禁止混合内容，直接 HTTP 图片/音乐在部分 WebView 上会被阻断，请优先使用 HTTPS；原生 ExoPlayer 的 HTTP 媒体按上述地址策略处理。

软件内置 6 个默认公开源（v4，2026-11 实测：25 个候选源 × 8 部片）。

| 源 | 可播率 | 中位倍数 | 最差倍数 | 卡片 | 备注 |
| --- | --- | --- | --- | --- | --- |
| **光速资源** | 8/8 | ×6.6 | ×3.2 | 0/48 | 全程不卡，推荐首选 |
| **创享资源** | 8/8 | ×6.7 | ×3.4 | 0/48 | 8/8 可播 + 备用线路多 |
| **速播资源** | 7/8 | ×9.1 | ×2.8 | 0/42 | 中位最快 |
| **新浪资源** | 7/8 | ×6.5 | ×2.9 | 0/42 | 起播稍慢但稳定 |
| 非凡API | 3/3 | ×16.7 | — | 0/8 | 1080p 宽屏补充 |
| 魔都资源 | 7/8 | ×3.6 | ×0.7 | 5/42 | 4K 补充，偶有慢分片 |

> 「中位倍数 / 最差倍数」= 源站单连接吞吐 ÷ 视频实际码率；卡片 = 分片下载耗时超过其视频时长的次数。
> 选型标准是**加载不卡**而非标称像素：大量标着「HD/4K」的线路真实码率只有 0.8Mbps（分片实测），画质与标注并不一致。

v4 做了三件事：
- 新增「速播资源」「新浪资源」——两者在 8 部片测试中全程 0 卡片；
- 把 2026-11 实测**连接失败**的「红牛资源」「ikun资源」自动停用（条目保留，可在源管理中重新启用；升级不会删除你自己的源）；
- 保留「创享资源」并重新启用其光速线路——它是唯一「8/8 可播 + 最差 ×3.4 + 0 卡片」的组合。

源随时可能失效，可在源管理中删除或替换。升级客户端时会自动补齐**新增版本**的默认源，不会重新加回你手动删除过的源。

### 电影侠线路（实验）

桌面和 Android 可手动添加「电影侠线路（实验）」类型，复用 APK 中确认的 TXT / HTTPS 引导地址、线路解码格式和业务接口契约。

1. 打开「源管理」→「点播源」→「添加点播源」，将「源类型」改为「电影侠线路发现（实验）」并保存；不需要填写 CMS API 地址。
2. 在该源卡片点击「刷新线路」，主动查询引导源。添加、启用或启动应用均不会自动查询。
3. 查看返回的线路名称、ID、逻辑地址和缓存地址，点击「选择此线路」。选择仅接受最近一次原生发现的结果；重启或结果超过 10 分钟后，需要重新刷新再选择。
4. 选中线路后，应用会使用该线路的 HTTPS 接口加载首页、关键词搜索、影片详情和播放直链；普通 CMS 源与原有订阅导入方式保持兼容。

关键词搜索需要服务端下发 `X-Token`。与 APP 首次进入主页的行为一致，每个应用进程内首次搜索会向同一线路发送一次无字段 `POST user/anonymous`，创建一个设备绑定的匿名会话并从响应头取得令牌；之后搜索请求带 `userId` / `X-Token` 分页查询。令牌只保存在内存，不落盘、不发给其他主机；不涉及手机号、密码、账号登录或 HEN 风控流程。若匿名初始化失败，搜索页会显示该源的错误，不会伪造结果。首页、搜索、详情和播放均已在真实线路上验证。

业务请求只发往你选中的线路 `logic` 地址，使用与 APK 一致的签名头和响应解密；除首次搜索的一次无字段匿名初始化 POST 外均为只读 GET。HTTPS 保持证书校验，不绕过 TLS、不请求未选中的线路、不接受渲染层传入的线路地址。线路地址仍来自未认证的引导数据，发现成功不代表长期可用。

发现过程限制超时、响应大小和记录数量，校验四字段及公共 HTTPS 主机地址。Android 端三个 TXT 引导域优先通过 AliDNS 的标准 DNS-over-HTTPS 二进制接口查询，查询失败或没有有效线路时，在同一时间预算内回退至 Google DNS JSON；桌面端使用系统解析器。两种解析服务均为原生固定配置，保持公共网络和 HTTPS 证书校验；DNS、连接、证书与响应格式错误分开显示。APK 内的固定引导地址仍仅用于已确认的 `name=vod` 请求。修复仅经过离线响应注入回归，不代表当前引导服务或用户网络已实测可达。

### 更多源

- 社区订阅（TVBox 配置等）可通过「源管理 → 订阅导入」批量添加
- 仓库 `scripts/` 内置了测源工具（见下文"源探测工具"）

### 导入订阅

「源管理」→「订阅导入」，支持：

| 格式 | 说明 |
| --- | --- |
| TVBox 配置 | JSON，自动提取 `sites` 中 type 1/3 且 api 为 URL 的条目 |
| LibreTV-SourceList | JSON，`sources` 数组 |
| 纯数组 | `["https://a.com/api.php/provide/vod", ...]` |
| M3U/M3U8 直播列表 | 直接粘内容或填订阅 URL |

导入内容自动去重（按地址比对）。

### 直播

「源管理」→「直播源」添加 M3U 订阅地址（如 `https://example.com/iptv.m3u`），到「直播」页即可按分组浏览、搜索、收藏频道并播放。

### 搜索技巧

- 关键词尽量简短（如「流浪地球」而不是「流浪地球2 高清完整版」）
- 结果卡片左上角显示「N 源」表示多个源都有该片，点击卡片展开选择来源
- 某个源加载慢或不可用时，可到源管理禁用它，搜索会更快
- 电影侠线路每个进程的首次搜索会多一次匿名会话初始化请求，之后复用内存中的 `X-Token`；服务端返回“请重新初始化”时会自动重建一次

## 技术架构

```
┌───────────────────────────── 渲染进程（React UI）─────────────────────────────┐
│  首页 · 搜索 · 详情 · 播放(ArtPlayer) · 直播(IPTV) · 收藏 · 历史 · 源管理 · 设置   │
└───────▲──────────────────────────────────────────────────────────────────────┘
        │ IPC（contextBridge，类型安全）
┌───────┴───────────────────────── 主进程（Node）──────────────────────────────┐
│ cms.ts       苹果CMS 客户端（搜索/详情，超时与回退）                             │
│ aggregator.ts 跨源聚合（标题归一化去重、元数据合并）                             │
│ proxy.ts     本地流媒体代理（防盗链头、CORS、m3u8 改写、Range 透传、             │
│              分片预取、透明重试）                                              │
│ prefetch.ts  VOD 分片预取缓存（播放第 N 片时后台并行拉 N+1..N+3，吸收源站抖动）    │
│ m3u8.ts      播放列表解析/改写/广告过滤（纯函数，可测）                          │
│ m3u.ts       直播 M3U 解析                                                  │
│ subscriptions.ts 订阅解析（TVBox/LibreTV/数组/M3U）                          │
│ store.ts     本地 JSON 持久化（userData/libretv-data.json，防抖写入）           │
└──────────────────────────────────────────────────────────────────────────────┘
```

**为什么需要本地代理**：浏览器/渲染进程直接请求源站 m3u8 会碰到两类问题——CORS 跨域限制，以及源站按 Referer 校验的防盗链。主进程代理自动附加正确的请求头并把播放列表内部所有地址改写成代理地址（携带原始 Referer 参数），播放器请求时对每一层都无感知。

**为什么卡顿在客户端可以改善**：实测发现很多采集源 CDN 按「单连接」限速且吞吐抖动大（例如某 1080P 流需 4.1Mbps，单连接只能跑出 2.3~4.2Mbps，偶发 3~10 秒的慢分片）。播放器默认沿单连接按需拉片，CDN 抖一下进度条就卡一下。代理内置的**分片预取**在播放第 N 片时用后台连接并行拉取第 N+1~N+3 片存入内存，播放器要片时直接命中——抖动被后台预取吸收，实测同一线路播放等待从平均 2.5 秒降到 0.4 秒以内。预取只对 VOD 生效（直播分片不做缓存，避免正确性风险），并带 LRU 上限（默认 96MB）防止内存膨胀。

### 项目结构

```
src/
├─ main/          主进程：cms / aggregator / proxy / m3u8 / m3u / subscriptions / store / ipc
│  └─ *.test.ts   单元测试（vitest）
├─ preload/       contextBridge 暴露的 API（window.libretv.*）
├─ shared/        跨进程共享类型与纯函数（types / ipc / vod）
└─ renderer/      React UI（pages / components / state）
```

## 源探测工具

仓库自带脚本用于批量验证采集源质量（也需要 Node 环境）：

```bash
# 批量探测源的连通性/延迟/结果数/HLS 占比
node scripts/test-sources.mjs                     # 内置候选列表
node scripts/test-sources.mjs candidates.json     # 自定义候选 [[name, api], ...]
KEYWORD=电影 node scripts/test-sources.mjs        # 自定义关键词

# 画质横评（多部影片统计 HD 标注命中）
node scripts/quality-compare.mjs

# 端到端播放验证（搜索→详情→m3u8→分片，最终裁判）
node scripts/playback-verify.mjs

# 真实分辨率探测（从 m3u8 读 RESOLUTION/码率）
node scripts/resolution-probe.mjs

# 卡顿诊断（顺序拉片实测吞吐 vs 流所需码率、慢分片、TTFB、并发收益）
node scripts/stutter-diagnose.mjs

# 源站横评（搜索→播放列表→分片：起播 TTFB、实际码率、倍数、卡片）
node scripts/source-bench.mjs                       # 全部候选
ONLY=红牛,创享 MOVIES=哪吒之魔童闹海 node scripts/source-bench.mjs

# 线路级横评（同一部片对比各源指定线路，输出中位倍数/卡率）
node scripts/line-bench.mjs
MOVIES=哪吒之魔童闹海,碟中谍8 node scripts/line-bench.mjs

# 回放模拟（以播放速度请求分片，直连 vs 代理预取的等待时间对比，需先构建 .tmp-proxy.mjs）
node node_modules/esbuild/bin/esbuild src/main/proxy.ts --bundle --platform=node --format=esm --outfile=scripts/.tmp-proxy.mjs
SPEED=3 COUNT=12 node scripts/replay-sim.mjs 0
```

## 常见问题

**Q：搜索没有结果？**
先到「源管理」用「全部测活」检查源状态。公共采集源随时可能变更或失效，建议多收藏几个可用的源（可通过订阅导入批量添加）。

**Q：播放一直转圈或报错？**
1. 换一条播放线路或换一个源试试（不同源清晰度、稳定性不同）
2. 个别卡顿可以在设置里调大「请求超时」
3. 部分源使用非常规 DRM 加密，客户端无法播放，属于正常现象

**Q：为什么有些线路看一会儿就卡一下？**
多为源站 CDN 的单连接限速与抖动（实测部分源单连接吞吐贴边甚至低于电影码率）。客户端已内置分片预取与透明重试尽量抹平，但若源站本身带宽持续不足（如高峰期），建议切换到另一条线路或另一个源；也可用 `scripts/stutter-diagnose.mjs` 实测确认是源站问题还是本机网络问题。

**Q：拖进度条后很卡？**
HLS 拖动依赖分片 Range 请求，源站限速时会有缓冲，属源站带宽限制。

**Q：数据存在哪里？卸载会丢吗？**
存于 `%APPDATA%/libretv-desktop/libretv-data.json`（设置页有显示代理地址；卸载或手动删除该目录后数据清空）。

**Q：视频内容有广告？**
广告由源站注入（分片级/贴片），设置中的「过滤广告分片」为实验性保守策略，默认关闭，开启后可能误杀正常内容。

## 开发路线（后续可迭代）

- 首页推荐（豆瓣/番剧榜单）
- EPG 电视节目单
- 进度云同步
- macOS / Linux 打包
- 应用图标（当前为占位符）

## License

[AGPL-3.0](LICENSE)。本项目代码基于 [LibreSpark/LibreTV](https://github.com/LibreSpark/LibreTV)（AGPL-3.0）的协议实现思路开发，作为其桌面端衍生作品同样以 AGPL-3.0 发布。

多源音源清单、逐源流式聚合与下载完整性校验思路参考开源项目 [HRuiCcc/RuiC-MusicDock](https://github.com/HRuiCcc/RuiC-MusicDock)（MIT License）；客户端内对应 TypeScript / Kotlin 实现为本项目独立编写，不引入 Python 运行时或第三方二进制。
