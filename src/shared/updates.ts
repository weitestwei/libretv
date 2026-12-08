/** 双端共用的在线更新清单与状态；下载地址仅由原生端读取发布清单。 */
export interface UpdateArtifact {
  platform: 'windows' | 'android'
  arch: 'x64' | 'universal'
  kind: 'installer' | 'portable' | 'apk'
  url: string
  sha256: string
  size: number
  versionCode?: number
}

export interface UpdateManifest {
  schemaVersion: 1
  version: string
  publishedAt: string
  notes: string
  artifacts: UpdateArtifact[]
}

export type UpdatePhase =
  | 'unconfigured'
  | 'idle'
  | 'checking'
  | 'available'
  | 'unavailable'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface UpdateStatus {
  phase: UpdatePhase
  currentVersion: string
  currentVersionCode?: number
  release?: {
    version: string
    publishedAt: string
    notes: string
    size: number
  }
  downloadedBytes: number
  totalBytes: number
  installAction?: 'reveal' | 'install'
  verificationNotice?: string
  error?: string
}

export interface UpdateApi {
  status(): Promise<UpdateStatus>
  check(): Promise<UpdateStatus>
  download(): Promise<UpdateStatus>
  cancel(): Promise<UpdateStatus>
  install(): Promise<UpdateStatus>
}

/** 只比较正式发行版本，避免 0.6.10 按字符串排在 0.6.9 之前。 */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => {
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
      throw new Error('更新版本号必须为正式的 major.minor.patch 版本')
    }
    const parts = value.split('.').map(Number)
    if (parts.some((part) => !Number.isSafeInteger(part))) throw new Error('更新版本号超出范围')
    return parts
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1
  }
  return 0
}

export function updateHttpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192) throw new Error('更新地址无效')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('更新地址必须为不含凭据和片段的 HTTPS 地址')
  }
  return url.href
}

/** 运行时严格检查远端清单，不把不完整的下载视为可安装更新。 */
export function parseUpdateManifest(value: unknown): UpdateManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('更新清单格式无效')
  const input = value as Record<string, unknown>
  if (input.schemaVersion !== 1 || typeof input.version !== 'string') throw new Error('更新清单版本无效')
  compareVersions(input.version, input.version)
  if (typeof input.publishedAt !== 'string' || input.publishedAt.length > 40 ||
      !/^\d{4}-\d{2}-\d{2}T/.test(input.publishedAt) || !Number.isFinite(Date.parse(input.publishedAt))) {
    throw new Error('更新发布时间无效')
  }
  if (typeof input.notes !== 'string' || input.notes.length > 20000) throw new Error('更新说明超过限制或格式无效')
  if (!Array.isArray(input.artifacts) || input.artifacts.length === 0 || input.artifacts.length > 16) {
    throw new Error('更新安装包列表无效')
  }
  const seen = new Set<string>()
  const artifacts = input.artifacts.map((entry): UpdateArtifact => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('更新安装包格式无效')
    const artifact = entry as Record<string, unknown>
    const { platform, arch, kind, size, versionCode } = artifact
    if (!((platform === 'windows' && arch === 'x64' && (kind === 'installer' || kind === 'portable')) ||
          (platform === 'android' && arch === 'universal' && kind === 'apk'))) {
      throw new Error('更新安装包平台或类型无效')
    }
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > 2 * 1024 * 1024 * 1024) {
      throw new Error('更新安装包大小无效')
    }
    if (typeof artifact.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(artifact.sha256)) {
      throw new Error('更新安装包 SHA-256 无效')
    }
    if (platform === 'android' && (typeof versionCode !== 'number' || !Number.isSafeInteger(versionCode) ||
        versionCode <= 0 || versionCode > 2147483647)) throw new Error('Android 更新版本代码无效')
    const key = `${platform}:${arch}:${kind}`
    if (seen.has(key)) throw new Error('更新清单包含重复安装包')
    seen.add(key)
    return {
      platform, arch, kind,
      url: updateHttpsUrl(artifact.url),
      sha256: artifact.sha256.toLowerCase(), size,
      ...(platform === 'android' ? { versionCode: versionCode as number } : {})
    }
  })
  return { schemaVersion: 1, version: input.version, publishedAt: input.publishedAt, notes: input.notes, artifacts }
}
