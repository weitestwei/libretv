import { app, dialog, shell } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { IncomingMessage } from 'node:http'
import { compareVersions, parseUpdateManifest, updateHttpsUrl } from '@shared/updates'
import type { UpdateArtifact, UpdateManifest, UpdateStatus } from '@shared/updates'
import { requestPinned } from './http'
import { saveNow } from './store'

// Replaced by main.define at build time. Runtime environment / renderer input is never used.
declare const __LIBRETV_UPDATE_URL__: string
declare const __LIBRETV_WINDOWS_UPDATE_MODE__: string

type WindowsUpdateMode = 'signed' | 'manual'

const MANUAL_VERIFICATION_NOTICE = '未验证发布者身份。文件大小、SHA-256 和版本校验不能证明发布者身份；请自行确认来源并手动安装，应用不会自动运行安装包或退出。'
const MANIFEST_LIMIT = 256 * 1024
const ARTIFACT_LIMIT = 2 * 1024 * 1024 * 1024
const CHECK_TIMEOUT = 12_000
const DOWNLOAD_TIMEOUT = 30 * 60_000
const IDLE_TIMEOUT = 30_000
const REDIRECTS = new Set([301, 302, 303, 307, 308])

export interface ExecutableInspection {
  status: string
  signerSha256?: string | null
  productVersion?: string
  fileVersion?: string
}

/** Main-process dependencies only; none of these options are exposed over IPC. */
export interface WindowsUpdaterOptions {
  manifestUrl: string
  currentVersion: string
  executablePath: string
  installerDirectory: string
  portableDirectory: string
  mode?: WindowsUpdateMode
  platform?: NodeJS.Platform
  arch?: string
  request?: typeof requestPinned
  inspectExecutable: (file: string, signal: AbortSignal) => Promise<ExecutableInspection>
  confirm: (options: { version: string; portable: boolean; manual: boolean }) => Promise<boolean>
  openInstaller: (file: string) => Promise<string>
  reveal: (file: string) => void
  save: () => void | Promise<void>
  quit: () => void
  /** Tests may shorten deadlines; they cannot raise the production limits. */
  timeouts?: { checkMs?: number; downloadMs?: number; idleMs?: number; installMs?: number }
}

interface Operation {
  kind: 'check' | 'download' | 'install'
  controller: AbortController
  promise: Promise<void>
}

interface StagedUpdate {
  directory: string
  file: string
  artifact: UpdateArtifact
  manifest: UpdateManifest
}

function reason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('更新已取消')
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw reason(signal)
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(reason(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(reason(signal))
    signal.addEventListener('abort', abort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function deadline(value: number | undefined, maximum: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.min(value, maximum) : maximum
}

function checkSignature(inspection: ExecutableInspection, version: string, mode: WindowsUpdateMode): void {
  const unsigned = mode === 'manual' && inspection.status === 'NotSigned' && inspection.signerSha256 == null
  if (!unsigned && (inspection.status !== 'Valid' || !/^[a-fA-F0-9]{64}$/.test(inspection.signerSha256 ?? ''))) {
    throw new Error(mode === 'manual'
      ? '更新文件签名状态不安全或未知，仅允许无证书的 NotSigned 文件或通过严格 Valid 签名验证的文件'
      : '更新文件没有通过 Windows Authenticode Valid 签名验证，不能安装或作为正式便携版使用')
  }
  const embedded = inspection.productVersion?.trim() || inspection.fileVersion?.trim()
  if (embedded !== version && embedded !== `${version}.0`) {
    throw new Error('更新文件的内嵌版本无法验证或与更新清单不一致，不能安装')
  }
}

function declaredLength(response: IncomingMessage, maximum: number, exact?: number): void {
  const encoding = response.headers['content-encoding']
  if (encoding && String(encoding).toLowerCase() !== 'identity') throw new Error('更新服务器必须返回未经压缩的原始文件')
  const header = response.headers['content-length']
  if (header === undefined) return
  if (typeof header !== 'string' || !/^\d+$/.test(header)) throw new Error('更新响应 Content-Length 无效')
  const size = Number(header)
  if (!Number.isSafeInteger(size) || size > maximum) throw new Error('更新响应超过允许的大小上限')
  if (exact !== undefined && size !== exact) throw new Error('更新文件 Content-Length 与清单大小不一致')
}

export class WindowsUpdater {
  private readonly options: WindowsUpdaterOptions
  private readonly request: typeof requestPinned
  private readonly manifestUrl: string
  private readonly mode: WindowsUpdateMode
  private readonly configurationError?: string
  private state: UpdateStatus
  private manifest?: UpdateManifest
  private artifact?: UpdateArtifact
  private staged?: StagedUpdate
  private operation?: Operation
  private installationStarted = false

  constructor(options: WindowsUpdaterOptions) {
    this.options = options
    this.request = options.request ?? requestPinned
    let url = ''
    let configurationError: string | undefined
    if (options.manifestUrl) {
      try { url = updateHttpsUrl(options.manifestUrl) } catch {
        configurationError = '编译时更新地址无效，必须配置不含凭据和片段的 HTTPS 地址'
      }
    }
    this.manifestUrl = url
    const mode = options.mode === undefined ? 'signed' : options.mode
    if (mode !== 'signed' && mode !== 'manual') configurationError = '编译时 Windows 更新模式无效，只允许 signed 或 manual'
    this.mode = mode === 'manual' ? 'manual' : 'signed'
    this.configurationError = configurationError
    const configured = !!url && !configurationError
    this.state = {
      phase: configured ? 'idle' : 'unconfigured', currentVersion: options.currentVersion,
      downloadedBytes: 0, totalBytes: 0,
      ...(!configured ? { error: configurationError ?? '当前构建未配置在线更新地址' } : {})
    }
  }

  status(): UpdateStatus {
    return {
      ...this.state, installAction: this.mode === 'manual' || this.artifact?.kind === 'portable' ? 'reveal' : 'install',
      ...(this.mode === 'manual' ? { verificationNotice: MANUAL_VERIFICATION_NOTICE } : {}),
      ...(this.state.release ? { release: { ...this.state.release } } : {})
    }
  }

  check(): Promise<UpdateStatus> {
    if (!this.supported()) return Promise.resolve(this.status())
    // A check never replaces the manifest that owns an active or completed download.
    if (this.operation) return this.operation.kind === 'check'
      ? this.operation.promise.then(() => this.status()) : Promise.resolve(this.status())
    if (this.staged) return Promise.resolve(this.status())
    this.manifest = undefined
    this.artifact = undefined
    this.state = { phase: 'checking', currentVersion: this.options.currentVersion, downloadedBytes: 0, totalBytes: 0 }
    const operation = this.start('check', deadline(this.options.timeouts?.checkMs, CHECK_TIMEOUT), async (op) => {
      const response = await this.response(this.manifestUrl, op, 'application/json')
      let bytes = 0
      const chunks: Buffer[] = []
      try {
        declaredLength(response, MANIFEST_LIMIT)
        for await (const chunk of response) {
          throwIfAborted(op.controller.signal)
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          if (buffer.length > MANIFEST_LIMIT - bytes) throw new Error('更新清单超过 256 KiB 限制')
          bytes += buffer.length
          chunks.push(buffer)
        }
        throwIfAborted(op.controller.signal)
        const manifest = parseUpdateManifest(JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')))
        const candidates = manifest.artifacts.filter((artifact) => artifact.platform === 'windows' && artifact.arch === 'x64')
        const artifact = candidates.find((item) => item.kind === 'installer') ?? candidates.find((item) => item.kind === 'portable')
        if (!artifact) throw new Error('更新清单不包含 Windows x64 安装器或便携版')
        if (!this.owns(op)) return
        if (compareVersions(manifest.version, this.options.currentVersion) <= 0) {
          this.state = { ...this.state, phase: 'up-to-date' }
          return
        }
        this.manifest = manifest
        this.artifact = artifact
        this.state = {
          ...this.state, phase: 'available', totalBytes: artifact.size,
          release: {
            version: manifest.version, publishedAt: manifest.publishedAt, size: artifact.size,
            notes: artifact.kind === 'portable'
              ? `便携版更新：下载验证后只打开下载位置，请关闭当前应用后手动使用新版本；不会覆盖运行中的文件。\n\n${manifest.notes}`
              : manifest.notes
          }
        }
      } finally { response.destroy() }
    })
    return operation.promise.then(() => this.status())
  }

  /** Starts a background job. Poll status() for byte progress and completion. */
  download(): UpdateStatus {
    if (!this.supported() || this.operation || this.staged) return this.status()
    const manifest = this.manifest
    const artifact = this.artifact
    if (!manifest || !artifact) return this.fail(new Error('请先检查更新并选择可用的 Windows 更新'))
    this.state = { ...this.state, phase: 'downloading', downloadedBytes: 0, totalBytes: artifact.size, error: undefined }
    this.start('download', deadline(this.options.timeouts?.downloadMs, DOWNLOAD_TIMEOUT), async (op) => {
      let directory: string | undefined
      let completed = false
      try {
        const root = this.mode === 'manual' || artifact.kind === 'portable' ? this.options.portableDirectory : this.options.installerDirectory
        await mkdir(root, { recursive: true })
        throwIfAborted(op.controller.signal)
        directory = await mkdtemp(join(root, 'update-'))
        const partial = join(directory, 'download.part')
        const file = join(directory, `LibreTV-${manifest.version}-${artifact.kind}.exe`)
        const response = await this.response(artifact.url, op, 'application/octet-stream')
        try {
          declaredLength(response, ARTIFACT_LIMIT, artifact.size)
          const hash = createHash('sha256')
          let size = 0
          const meter = new Transform({
            transform: (chunk: Buffer, _encoding, done) => {
              if (chunk.length > Math.min(ARTIFACT_LIMIT, artifact.size) - size) {
                done(new Error('更新文件实际大小超过清单大小或 2 GiB 上限'))
                return
              }
              size += chunk.length
              hash.update(chunk)
              if (this.owns(op)) this.state = { ...this.state, downloadedBytes: size }
              done(null, chunk)
            }
          })
          await pipeline(response, meter, createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal: op.controller.signal })
          if (size !== artifact.size) throw new Error('更新文件不完整，实际大小与清单不一致')
          if (hash.digest('hex') !== artifact.sha256) throw new Error('更新文件 SHA-256 校验失败')
          // Signature APIs inspect .exe metadata, so rename only after byte verification.
          throwIfAborted(op.controller.signal)
          await rename(partial, file)
          const inspected = await abortable(this.options.inspectExecutable(file, op.controller.signal), op.controller.signal)
          checkSignature(inspected, manifest.version, this.mode)
          throwIfAborted(op.controller.signal)
          if (!this.owns(op)) return
          this.staged = { directory, file, artifact, manifest }
          completed = true
          this.state = { ...this.state, phase: 'downloaded', downloadedBytes: size, error: undefined }
        } finally { response.destroy() }
      } finally {
        if (directory && !completed) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
      }
    })
    return this.status()
  }

  cancel(): UpdateStatus {
    // Windows has taken ownership once launch begins; cancellation cannot undo that launch.
    if (this.installationStarted || !this.operation) return this.status()
    if (this.operation.kind === 'install') {
      this.operation.controller.abort(new Error('更新安装已取消'))
      this.operation = undefined
      this.state = { ...this.state, phase: this.staged ? 'downloaded' : 'available', error: undefined }
      return this.status()
    }
    this.operation?.controller.abort(new Error('更新已取消'))
    this.operation = undefined
    const staged = this.staged
    this.staged = undefined
    if (staged) void rm(staged.directory, { recursive: true, force: true }).catch(() => undefined)
    if (this.state.phase === 'unconfigured' || (!this.manifest && this.state.phase === 'idle')) return this.status()
    this.state = {
      ...this.state, phase: this.artifact ? 'available' : 'idle', downloadedBytes: 0,
      totalBytes: this.artifact?.size ?? 0, error: undefined
    }
    return this.status()
  }

  install(): Promise<UpdateStatus> {
    if (!this.supported() || this.installationStarted) return Promise.resolve(this.status())
    if (this.operation) return this.operation.kind === 'install'
      ? this.operation.promise.then(() => this.status()) : Promise.resolve(this.status())
    const staged = this.staged
    if (!staged) return Promise.resolve(this.fail(new Error('尚无已下载并验证的更新文件')))
    this.state = { ...this.state, phase: 'installing', error: undefined }
    const operation = this.start('install', deadline(this.options.timeouts?.installMs, 10 * 60_000), async (op) => {
      let current: ExecutableInspection | undefined
      if (this.mode === 'signed' && staged.artifact.kind === 'installer') {
        current = await abortable(this.options.inspectExecutable(this.options.executablePath, op.controller.signal), op.controller.signal)
        if (current.status !== 'Valid' || !/^[a-fA-F0-9]{64}$/.test(current.signerSha256 ?? '')) {
          throw new Error('当前应用未能证明具有有效 Authenticode 签名（可能为未签名测试版），无法确认更新发布者，禁止自动安装；请从可信发布渠道手动安装正式版')
        }
      }
      try {
        const confirmed = await abortable(this.options.confirm({
          version: staged.manifest.version, portable: staged.artifact.kind === 'portable', manual: this.mode === 'manual'
        }), op.controller.signal)
        throwIfAborted(op.controller.signal)
        if (!this.owns(op)) return
        if (!confirmed) {
          this.state = { ...this.state, phase: 'downloaded' }
          return
        }
        // Re-read the on-disk bytes and signature after confirmation; never trust a cached result.
        await this.verifyStaged(staged, op.controller.signal)
        const downloaded = await abortable(this.options.inspectExecutable(staged.file, op.controller.signal), op.controller.signal)
        checkSignature(downloaded, staged.manifest.version, this.mode)
        if (current && current.signerSha256!.toLowerCase() !== downloaded.signerSha256!.toLowerCase()) {
          throw new Error('更新签名证书与当前应用发布者不一致，禁止自动安装')
        }
        throwIfAborted(op.controller.signal)
        if (!this.owns(op)) return
        if (this.mode === 'manual' || staged.artifact.kind === 'portable') {
          this.options.reveal(staged.file)
          this.state = { ...this.state, phase: 'downloaded' }
          return
        }
        // saveNow failures stop the launch. app.quit() follows the application's normal quit hooks.
        await this.options.save()
        throwIfAborted(op.controller.signal)
        if (!this.owns(op)) return
        this.installationStarted = true
        try {
          const error = await this.options.openInstaller(staged.file)
          if (error) throw new Error(`Windows 无法打开更新安装器：${error}`)
        } catch (error) {
          this.installationStarted = false
          throw error
        }
        this.options.quit()
      } catch (error) {
        // Explicit cancellation transfers ownership and preserves the download; failures permit a clean retry.
        if (this.operation === op && this.staged === staged) {
          this.staged = undefined
          await rm(staged.directory, { recursive: true, force: true }).catch(() => undefined)
        }
        throw error
      }
    })
    return operation.promise.then(() => this.status())
  }

  private supported(): boolean {
    if (!this.manifestUrl || this.configurationError) {
      this.state = { ...this.state, phase: 'unconfigured', error: this.configurationError ?? '当前构建未配置在线更新地址' }
      return false
    }
    if ((this.options.platform ?? process.platform) !== 'win32' || (this.options.arch ?? process.arch) !== 'x64') {
      this.fail(new Error('此在线更新模块只支持 Windows x64'))
      return false
    }
    return true
  }

  private fail(error: unknown): UpdateStatus {
    this.state = { ...this.state, phase: 'error', error: error instanceof Error ? error.message : '更新失败，请重试' }
    return this.status()
  }

  private owns(operation: Operation): boolean {
    return this.operation === operation && !operation.controller.signal.aborted
  }

  private start(kind: Operation['kind'], timeoutMs: number, work: (op: Operation) => Promise<void>): Operation {
    const operation: Operation = { kind, controller: new AbortController(), promise: Promise.resolve() }
    this.operation = operation
    const timer = setTimeout(() => operation.controller.abort(new Error(kind === 'check' ? '更新检查超过 12 秒时限' : '更新操作超时，请重试')), timeoutMs)
    timer.unref?.()
    operation.promise = Promise.resolve().then(() => work(operation)).catch((error: unknown) => {
      // Explicit cancellation transfers ownership; late completions cannot overwrite the next job.
      if (this.operation === operation) this.fail(operation.controller.signal.aborted ? reason(operation.controller.signal) : error)
    }).finally(() => {
      clearTimeout(timer)
      if (this.operation === operation) this.operation = undefined
    })
    return operation
  }

  private async response(value: string, operation: Operation, accept: string): Promise<IncomingMessage> {
    const signal = operation.controller.signal
    let url = updateHttpsUrl(value)
    for (let redirects = 0; ; redirects += 1) {
      throwIfAborted(signal)
      // requestPinned rejects every private/reserved DNS answer and pins TLS to a checked public IP.
      // No localNetworkOrigin, credentials, or caller-provided headers are ever forwarded.
      const pending = this.request(url, {
        method: 'GET', signal, timeout: deadline(this.options.timeouts?.idleMs, IDLE_TIMEOUT),
        headers: { Accept: accept, 'Accept-Encoding': 'identity', 'User-Agent': 'LibreTV-Updater' }
      })
      void pending.then((response) => { if (signal.aborted) response.destroy() }, () => undefined)
      const response = await abortable(pending, signal)
      if (REDIRECTS.has(response.statusCode ?? 0)) {
        response.destroy()
        if (redirects >= 5) throw new Error('更新地址重定向次数超过 5 次限制')
        const location = response.headers.location
        if (!location || location.length > 8192) throw new Error('更新服务器重定向地址无效')
        // Validate HTTPS before the next pinned request, including on cross-origin redirects.
        url = updateHttpsUrl(new URL(location, url).href)
        continue
      }
      if (response.statusCode !== 200) {
        response.destroy()
        throw new Error(`更新服务器返回 HTTP ${response.statusCode ?? '未知状态'}`)
      }
      const onAbort = (): void => { response.destroy(reason(signal)) }
      signal.addEventListener('abort', onAbort, { once: true })
      response.once('close', () => signal.removeEventListener('abort', onAbort))
      if (signal.aborted) onAbort()
      return response
    }
  }

  private async verifyStaged(staged: StagedUpdate, signal: AbortSignal): Promise<void> {
    const [directory, stats] = await Promise.all([lstat(staged.directory), lstat(staged.file)])
    if (!directory.isDirectory() || directory.isSymbolicLink() || !stats.isFile() || stats.isSymbolicLink() ||
        stats.size !== staged.artifact.size || stats.size > ARTIFACT_LIMIT) {
      throw new Error('已下载更新的文件类型或大小已改变，请重新下载')
    }
    const hash = createHash('sha256')
    let size = 0
    const input = createReadStream(staged.file, { signal })
    for await (const chunk of input) {
      throwIfAborted(signal)
      size += chunk.length
      if (size > staged.artifact.size) throw new Error('已下载更新的大小已改变，请重新下载')
      hash.update(chunk)
    }
    if (size !== staged.artifact.size || hash.digest('hex') !== staged.artifact.sha256) {
      throw new Error('已下载更新的 SHA-256 或大小已改变，请重新下载')
    }
  }
}

const INSPECT_EXECUTABLE = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
$s = Get-AuthenticodeSignature -LiteralPath $p
$v = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($p)
$digest = $null
if ($s.SignerCertificate) {
  $h = [System.Security.Cryptography.SHA256]::Create()
  try { $digest = ([BitConverter]::ToString($h.ComputeHash($s.SignerCertificate.RawData))).Replace('-', '').ToLowerInvariant() }
  finally { $h.Dispose() }
}
@{ status = $s.Status.ToString(); signerSha256 = $digest; productVersion = $v.ProductVersion; fileVersion = $v.FileVersion } | ConvertTo-Json -Compress
`

/** Inspects only built EXEs. Does not discover, open, import, or enumerate signing keys. */
export function inspectWindowsExecutable(file: string, signal: AbortSignal): Promise<ExecutableInspection> {
  if (process.platform !== 'win32') return Promise.reject(new Error('Authenticode 验证需要 Windows'))
  return new Promise((resolve, reject) => {
    const windows = process.env.SystemRoot || 'C:\\Windows'
    const env = Object.fromEntries(Object.keys(process.env).filter((key) =>
      !/^(?:WIN_)?CSC_|^LIBRETV_RELEASE_|^ORG_GRADLE_PROJECT_release(?:Store|Key)/i.test(key)
    ).map((key) => [key, process.env[key]]))
    const child = spawn(join(windows, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(INSPECT_EXECUTABLE, 'utf16le').toString('base64')
    ], { cwd: windows, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal })
    let output = ''
    let failed = false
    const fail = (): void => {
      if (failed) return
      failed = true
      child.kill()
      reject(new Error('Windows 签名/版本检查不可用、超时或被取消，更新不能安装'))
    }
    const timer = setTimeout(fail, 20_000)
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('data', (chunk: Buffer) => {
      if (Buffer.byteLength(output) + chunk.length > 64 * 1024) { fail(); return }
      output += chunk.toString('utf8')
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (failed) return
      if (code !== 0) { fail(); return }
      try {
        const result = JSON.parse(output.replace(/^\uFEFF/, '').trim()) as ExecutableInspection
        if (!result || typeof result.status !== 'string') throw new Error('Invalid inspection result')
        resolve(result)
      } catch { fail() }
    })
    child.stdin.end(JSON.stringify(file))
  })
}

let instance: WindowsUpdater | undefined

/** Lazy: importing this module never touches app paths, starts I/O, or checks for updates. */
export function getUpdater(): WindowsUpdater {
  if (!instance) {
    instance = new WindowsUpdater({
      manifestUrl: typeof __LIBRETV_UPDATE_URL__ === 'string' ? __LIBRETV_UPDATE_URL__ : '',
      mode: (typeof __LIBRETV_WINDOWS_UPDATE_MODE__ === 'undefined' ? 'signed' : __LIBRETV_WINDOWS_UPDATE_MODE__) as WindowsUpdateMode,
      currentVersion: app.getVersion(), executablePath: process.execPath,
      installerDirectory: join(app.getPath('userData'), 'updates'),
      portableDirectory: join(app.getPath('downloads'), 'LibreTV-updates'),
      inspectExecutable: inspectWindowsExecutable,
      confirm: async ({ version, portable, manual }) => {
        const reveal = manual || portable
        const result = await dialog.showMessageBox({
          type: manual ? 'warning' : 'question', title: reveal ? '打开 LibreTV 更新下载位置' : '安装 LibreTV 更新',
          message: reveal ? `LibreTV ${version}${portable ? ' 便携版' : ''} 已下载并通过文件校验` : `现在安装 LibreTV ${version}？`,
          detail: manual ? `${MANUAL_VERIFICATION_NOTICE}\n将打开下载位置。${portable ? '请关闭当前应用后手动使用新版本；不会覆盖运行中的文件。' : '请自行运行安装包完成安装。'}`
            : portable ? '将打开下载位置。请关闭当前应用后手动使用新版本；不会覆盖运行中的文件。'
              : '安装前会保存观看进度并正常退出应用，随后由 Windows 启动已验证的安装器。',
          buttons: [reveal ? '打开下载位置' : '保存并安装', '取消'], defaultId: 1, cancelId: 1, noLink: true
        })
        return result.response === 0
      },
      openInstaller: (file) => shell.openPath(file), reveal: (file) => shell.showItemInFolder(file),
      save: saveNow, quit: () => app.quit()
    })
  }
  return instance
}
