#!/usr/bin/env node
/** Prepare local staging from existing verified artifacts. Never builds, signs, or uploads. */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { exactWindowsVersion, readVersions, verifyArtifacts } from './verify-release.mjs'
import { extractDistribution, getDistribution, GITHUB_REPOSITORY } from './release-targets.mjs'

const MAX_ARTIFACT = 2 * 1024 * 1024 * 1024
const MAX_REPORT = 4 * 1024 * 1024
const MAX_NOTES = 256 * 1024
const FINGERPRINT = /^[a-fA-F0-9]{64}$/
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export const usage = `Usage: node scripts/prepare-update.mjs
  --report <existing-verification-report.json> [--report <additional-report.json>]
  --windows-installer <existing-setup.exe> --base-url <https://host/path/> --output <new-directory>
  [--windows-portable <existing-portable.exe>] [--notes-file <utf8-file>]
  [--distribution legacy|github] [--windows-mode signed|unsigned-manual]

Default signed mode also requires --android-apk, --windows-signer-sha256 and
--android-signer-sha256. Reports must be passing signed observations of the selected files.
Manual mode requires --windows-mode unsigned-manual --distribution github and a passing
unsigned-manual report classified manual-unsigned-release. Android is optional; if supplied,
it still requires its own signed report, --android-signer-sha256, exact target ID/version,
and a non-Debug build. Manual base-url must be the version's GitHub Releases download root.
Public signer fingerprints are 64 hex SHA-256 characters; no signing keys are opened.
Files are freshly verified and copied with a second hash check. Output must not exist and
its parent must exist. Creates latest.json, SHA256SUMS, index.html and binaries (flat for
manual GitHub Releases; artifacts/ for signed static hosting). No build, signing or upload.`

function releasePolicy(options) {
  const windowsMode = options.windowsMode ?? 'signed'
  if (!['signed', 'unsigned-manual'].includes(windowsMode)) throw new Error('windows-mode must be signed or unsigned-manual.')
  const distribution = getDistribution(options.distribution)
  if (windowsMode === 'unsigned-manual' && distribution.name !== 'github') {
    throw new Error('unsigned-manual requires explicit --distribution github.')
  }
  return { windowsMode, distribution, manual: windowsMode === 'unsigned-manual' }
}

export function parseArgs(supplied) {
  if (supplied.length === 1 && supplied[0] === '--help') return { help: true }
  const { args, distribution } = extractDistribution(supplied)
  const flags = new Map([
    ['--report', 'report'], ['--windows-installer', 'windowsInstaller'],
    ['--windows-portable', 'windowsPortable'], ['--android-apk', 'androidApk'],
    ['--windows-signer-sha256', 'windowsSignerSha256'], ['--android-signer-sha256', 'androidSignerSha256'],
    ['--base-url', 'baseUrl'], ['--output', 'output'], ['--notes-file', 'notesFile'], ['--windows-mode', 'windowsMode']
  ])
  const options = { distribution: distribution.name }
  for (let index = 0; index < args.length; index += 2) {
    const field = flags.get(args[index])
    const value = args[index + 1]
    if (!field || !value || value.startsWith('--')) throw new Error(usage)
    if (field === 'report' && options.report) {
      options.report = [...(Array.isArray(options.report) ? options.report : [options.report]), value]
    } else {
      if (Object.hasOwn(options, field)) throw new Error(usage)
      options[field] = value
    }
  }
  const { manual } = releasePolicy(options)
  const required = ['report', 'windowsInstaller', 'baseUrl', 'output',
    ...(!manual ? ['androidApk', 'windowsSignerSha256'] : []),
    ...(!manual || options.androidApk ? ['androidSignerSha256'] : [])]
  for (const field of required) {
    if (!options[field]) throw new Error(`Missing explicit ${field}.\n${usage}`)
  }
  return options
}

export function baseHttpsUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 8192) throw new Error('An explicit HTTPS base-url is required.')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('base-url must be HTTPS without credentials, fragment or query.')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

export function githubReleaseBaseUrl(value, version) {
  const url = baseHttpsUrl(value)
  if (!VERSION.test(version) || url.origin !== 'https://github.com' || url.pathname !== `/${GITHUB_REPOSITORY}/releases/download/v${version}/`) {
    throw new Error('Manual base-url must be the exact HTTPS GitHub Releases download root for this repository and checkout version.')
  }
  return url
}

function assertVersions(versions) {
  if (!versions || typeof versions.desktop !== 'string' || !VERSION.test(versions.desktop) ||
      versions.desktop.split('.').some((part) => !Number.isSafeInteger(Number(part))) ||
      versions.android?.versionName !== versions.desktop ||
      !Number.isSafeInteger(versions.android.versionCode) || versions.android.versionCode < 1 || versions.android.versionCode > 2147483647) {
    throw new Error('Desktop and Android checkout release versions must be identical and have a valid Android versionCode.')
  }
}

function sameVersion(observed, expected) {
  return typeof observed === 'string' && [expected, `${expected}.0`].includes(observed.trim())
}

function fingerprint(value, label) {
  if (typeof value !== 'string' || !FINGERPRINT.test(value)) throw new Error(`${label} requires an explicit SHA-256 public certificate fingerprint (64 hex characters).`)
  return value.toLowerCase()
}

function reportEnvelope(report, versions, distribution, manual) {
  assertVersions(versions)
  const target = getDistribution(distribution)
  if (!report || report.schemaVersion !== 1 || report.mode !== (manual ? 'unsigned-manual' : 'signed') || report.passed !== true ||
      !Array.isArray(report.failures) || report.failures.length !== 0 || !Array.isArray(report.artifacts) ||
      (manual ? report.buildClassification !== 'manual-unsigned-release' || target.name !== 'github' || report.distribution !== target.name
        : report.buildClassification !== undefined && report.buildClassification !== 'formal-signed-release') ||
      (report.distribution !== undefined && report.distribution !== target.name)) {
    throw new Error(manual
      ? 'A passing unsigned-manual report classified manual-unsigned-release for the github distribution is required.'
      : 'A passing --signed verifyArtifacts report is required; inspect, unsigned and local test reports are not releases.')
  }
  assertVersions(report.versions)
  if (report.versions.desktop !== versions.desktop || report.versions.android.versionCode !== versions.android.versionCode) {
    throw new Error('Verification report version metadata does not match this checkout.')
  }
  const allPaths = new Set()
  for (const entry of report.artifacts) {
    if (!entry || typeof entry.path !== 'string' || !entry.path || allPaths.has(resolve(entry.path))) {
      throw new Error('Verification report contains missing or duplicate artifact paths.')
    }
    if (manual && entry.format !== 'exe') throw new Error('Manual Windows reports may contain EXE artifacts only.')
    allPaths.add(resolve(entry.path))
  }
  return target
}

function selectedMetadata(report, item, versions) {
  const matches = report.artifacts.filter((entry) => resolve(entry.path) === item.source)
  if (matches.length !== 1) throw new Error(`Verification report does not uniquely cover selected ${item.kind} artifact.`)
  const artifact = matches[0]
  if (artifact.format !== (item.platform === 'windows' ? 'exe' : 'apk') || artifact.expectedVersion !== versions.desktop ||
      artifact.versionMatches !== true || artifact.version?.supported !== true ||
      !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || artifact.bytes > MAX_ARTIFACT ||
      typeof artifact.sha256 !== 'string' || !FINGERPRINT.test(artifact.sha256)) {
    throw new Error('Selected artifact has invalid hash, size, format or release version metadata.')
  }
  return artifact
}

/** Strict signed policy for both supplied reports and the fresh verifier result. */
export function validateSignedReport(report, selected, versions, signers, distribution = 'legacy') {
  const target = reportEnvelope(report, versions, distribution, false)
  return selected.map((item) => {
    const artifact = selectedMetadata(report, item, versions)
    const windows = item.platform === 'windows'
    const signature = artifact.signature
    if (signature?.supported !== true || signature.status !== (windows ? 'Valid' : 'verified')) {
      throw new Error('Selected artifact has no verified release signature.')
    }
    if (windows) {
      if (!sameVersion(artifact.version.productVersion, versions.desktop) ||
          fingerprint(signature.certificate?.sha256, 'Observed Windows signer') !== fingerprint(signers.windows, 'Windows signer')) {
        throw new Error('Windows embedded version or approved public signer fingerprint does not match.')
      }
    } else {
      if (signature.debugCertificate !== false || artifact.version.debuggable !== false || !Array.isArray(signature.certificates) || signature.certificates.length !== 1 ||
          /(?:^|,\s*)CN=Android Debug(?:,|$)/i.test(signature.certificates[0].subject ?? '') ||
          fingerprint(signature.certificates[0].sha256, 'Observed Android signer') !== fingerprint(signers.android, 'Android signer') ||
          artifact.version.versionName !== versions.android.versionName ||
          artifact.version.versionCode !== versions.android.versionCode ||
          artifact.version.applicationId !== target.applicationId) {
        throw new Error('APK must be non-Debug, use the approved signer, application ID and exact release versionCode/versionName.')
      }
    }
    return { ...item, bytes: artifact.bytes, sha256: artifact.sha256.toLowerCase() }
  })
}

export function validateManualReport(report, selected, versions, distribution = 'github') {
  reportEnvelope(report, versions, distribution, true)
  return selected.map((item) => {
    if (item.platform !== 'windows') throw new Error('Manual unsigned policy only accepts Windows EXE files.')
    const artifact = selectedMetadata(report, item, versions)
    const signature = artifact.signature
    if (signature?.supported !== true || signature.status !== 'NotSigned' || signature.certificate !== null || signature.timestampPresent !== false) {
      throw new Error('Manual Windows artifact must be NotSigned with no signing or timestamp certificate.')
    }
    if (!exactWindowsVersion(artifact.version, versions.desktop)) throw new Error('Manual Windows artifact must have exact embedded product and file versions.')
    return { ...item, bytes: artifact.bytes, sha256: artifact.sha256.toLowerCase() }
  })
}

async function regularFile(file, maximum, label) {
  const stats = await lstat(file)
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size <= 0 || stats.size > maximum) {
    throw new Error(`${label} must be a nonempty regular file within its size limit (no symbolic links).`)
  }
  return stats
}

async function boundedText(file, maximum, label) {
  await regularFile(file, maximum, label)
  const bytes = await readFile(file)
  if (bytes.length > maximum) throw new Error(`${label} grew beyond its size limit.`)
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
}

async function copyVerified(item, destination) {
  const hash = createHash('sha256')
  let size = 0
  const meter = new Transform({
    transform(chunk, _encoding, done) {
      if (chunk.length > Math.min(MAX_ARTIFACT, item.bytes) - size) {
        done(new Error('Artifact changed or exceeded the size limit during copying.'))
        return
      }
      size += chunk.length
      hash.update(chunk)
      done(null, chunk)
    }
  })
  await pipeline(createReadStream(item.source), meter, createWriteStream(destination, { flags: 'wx' }))
  if (size !== item.bytes || hash.digest('hex') !== item.sha256) throw new Error('Artifact changed since verification: copied SHA-256/size does not match verification report.')
}

function html(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

export function downloadPage(manifest, { windowsMode = 'signed' } = {}) {
  const manual = windowsMode === 'unsigned-manual'
  const labels = {
    installer: `Windows x64 安装版${manual ? '（未签名，手动安装）' : ''}`,
    portable: `Windows x64 便携版${manual ? '（未签名，手动安装）' : ''}`, apk: 'Android APK'
  }
  const downloads = manifest.artifacts.map((artifact) => `<li><a href="${html(artifact.url)}" download>${labels[artifact.kind]}</a> · ${html(artifact.size)} bytes<br><small>SHA-256: <code>${html(artifact.sha256)}</code></small></li>`).join('\n')
  const hasAndroid = manifest.artifacts.some((artifact) => artifact.platform === 'android')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>LibreTV ${html(manifest.version)} 下载</title>
<style>html{color-scheme:light;background:#fff}body{font:16px/1.6 system-ui,sans-serif;max-width:900px;margin:3rem auto;padding:0 1rem;color:#182334;background:#fff}a{color:#0756ba}li{margin:1rem 0}code{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f8;padding:1rem;border-radius:8px}small{color:#4b5563}</style></head>
<body><h1>LibreTV ${html(manifest.version)}</h1><p>发布时间：${html(manifest.publishedAt)}</p>
${manual ? '<p><strong>Windows 未签名手动安装（UNSIGNED-MANUAL）</strong>：请下载后核对 SHA-256，再手动安装。本版本不自动安装 Windows 更新。</p>' : ''}
<ul>${downloads}</ul><p><a href="./SHA256SUMS">SHA256SUMS</a> · <a href="./latest.json">${manual ? '版本清单' : '在线更新清单'}</a></p>
${hasAndroid ? '<p>Android 请安装使用相同发布者签名的正式 APK。</p>' : '<p>Android 正式 APK 尚未准备，本页暂不提供 Android 下载。</p>'}
<h2>更新说明</h2><pre>${html(manifest.notes)}</pre>
<p>便携版请先退出旧版本再手动使用新版本。</p>
</body></html>
`
}

/** Dependency injection is only for offline fixtures; CLI always invokes real verification tools. */
export async function prepareUpdate(options, dependencies = {}) {
  const { manual, distribution, windowsMode } = releasePolicy(options)
  const versions = (dependencies.readVersions ?? readVersions)()
  assertVersions(versions)
  const base = manual ? githubReleaseBaseUrl(options.baseUrl, versions.desktop) : baseHttpsUrl(options.baseUrl)
  const signers = {
    windows: manual && options.windowsSignerSha256 === undefined ? undefined : fingerprint(options.windowsSignerSha256, 'Windows signer'),
    android: manual && !options.androidApk && options.androidSignerSha256 === undefined ? undefined : fingerprint(options.androidSignerSha256, 'Android signer')
  }
  if (!options.output || !options.report || !options.windowsInstaller || (!manual && !options.androidApk)) throw new Error(usage)
  const output = resolve(options.output)
  const suffix = manual ? '-UNSIGNED-MANUAL' : ''
  const selected = [
    { source: resolve(options.windowsInstaller), platform: 'windows', arch: 'x64', kind: 'installer', name: `LibreTV-Setup-${versions.desktop}-windows-x64${suffix}.exe` },
    ...(options.windowsPortable ? [{ source: resolve(options.windowsPortable), platform: 'windows', arch: 'x64', kind: 'portable', name: `LibreTV-Portable-${versions.desktop}-windows-x64${suffix}.exe` }] : []),
    ...(options.androidApk ? [{ source: resolve(options.androidApk), platform: 'android', arch: 'universal', kind: 'apk', name: `LibreTV-${versions.desktop}-android-universal.apk` }] : [])
  ]
  if (new Set(selected.map((item) => item.source)).size !== selected.length) throw new Error('Each selected release kind must have a distinct source artifact.')
  for (const item of selected) {
    const name = manual && item.platform === 'windows'
      ? basename(item.source).replace(/(^|[_. -])unsigned-manual(?=[_. -]|$)/ig, '$1') : basename(item.source)
    if (extname(item.source).toLowerCase() !== (item.platform === 'windows' ? '.exe' : '.apk') || /(?:^|[_. -])(?:debug|unsigned|test)(?:[_. -]|$)/i.test(name)) {
      throw new Error('Only explicitly selected release EXE/APK files may be staged; Debug, unsigned and test artifacts are rejected (except Windows UNSIGNED-MANUAL in manual mode).')
    }
    await regularFile(item.source, MAX_ARTIFACT, 'Release artifact')
  }
  const reportPaths = (Array.isArray(options.report) ? options.report : [options.report]).map((file) => resolve(file))
  if (reportPaths.length < 1 || reportPaths.length > 16 || new Set(reportPaths).size !== reportPaths.length) {
    throw new Error('Supply 1–16 distinct signed reports (or strict manual Windows reports in manual mode).')
  }
  const approvedByPath = new Map()
  const allReportedPaths = new Set()
  for (const file of reportPaths) {
    const report = JSON.parse(await boundedText(file, MAX_REPORT, 'Verification report'))
    const covered = selected.filter((item) => Array.isArray(report?.artifacts) && report.artifacts.some((entry) =>
      typeof entry?.path === 'string' && resolve(entry.path) === item.source))
    let approved
    if (manual && report?.mode === 'unsigned-manual') {
      approved = validateManualReport(report, covered, versions, distribution.name)
    } else {
      if (manual && covered.some((item) => item.platform === 'windows')) throw new Error('Manual Windows artifacts require a passing unsigned-manual report classified manual-unsigned-release.')
      approved = validateSignedReport(report, covered, versions, signers, distribution.name)
    }
    if (covered.length === 0) throw new Error('Each supplied verification report must cover a selected release artifact.')
    for (const artifact of report.artifacts) {
      const path = resolve(artifact.path)
      if (allReportedPaths.has(path)) throw new Error('Verification reports contain duplicate artifact paths.')
      allReportedPaths.add(path)
    }
    for (const item of approved) approvedByPath.set(item.source, item)
  }
  const approved = selected.map((item) => {
    const entry = approvedByPath.get(item.source)
    if (!entry) throw new Error(`Verification reports do not cover selected ${item.kind} artifact.`)
    return entry
  })
  const notes = options.notesFile ? await boundedText(resolve(options.notesFile), MAX_NOTES, 'Notes file') : ''
  if (notes.length > 20_000) throw new Error('Release notes must not exceed 20000 characters.')
  const groups = manual
    ? [{ mode: 'unsigned-manual', items: selected.filter((item) => item.platform === 'windows') },
        { mode: 'signed', items: selected.filter((item) => item.platform === 'android') }]
    : [{ mode: 'signed', items: selected }]
  const verifiedByPath = new Map()
  for (const group of groups) {
    if (group.items.length === 0) continue
    const fresh = await (dependencies.verifyArtifacts ?? verifyArtifacts)(group.items.map((item) => item.source), {
      mode: group.mode, versions, distribution: distribution.name
    })
    const checked = group.mode === 'unsigned-manual'
      ? validateManualReport(fresh, group.items, versions, distribution.name)
      : validateSignedReport(fresh, group.items, versions, signers, distribution.name)
    for (const item of checked) verifiedByPath.set(item.source, item)
  }
  const verified = selected.map((item) => verifiedByPath.get(item.source))
  for (let index = 0; index < verified.length; index += 1) {
    if (verified[index].bytes !== approved[index].bytes || verified[index].sha256 !== approved[index].sha256) {
      throw new Error('Actual artifact SHA-256/size differs from the supplied verification report.')
    }
  }
  const now = (dependencies.now ?? (() => new Date()))()
  const manifest = {
    schemaVersion: 1, version: versions.desktop, publishedAt: now.toISOString(), notes,
    artifacts: verified.map((item) => ({
      platform: item.platform, arch: item.arch, kind: item.kind,
      url: new URL(`${manual ? '' : 'artifacts/'}${item.name}`, base).href,
      sha256: item.sha256, size: item.bytes,
      ...(item.platform === 'android' ? { versionCode: versions.android.versionCode } : {})
    }))
  }
  const serialized = JSON.stringify(manifest, null, 2) + '\n'
  if (Buffer.byteLength(serialized) > 256 * 1024) throw new Error('Generated manifest exceeds the updater 256 KiB limit.')
  let created = false
  try {
    await mkdir(output)
    created = true
    const binaryDirectory = manual ? output : join(output, 'artifacts')
    if (!manual) await mkdir(binaryDirectory)
    const sums = []
    for (const item of verified) {
      await copyVerified(item, join(binaryDirectory, item.name))
      sums.push(`${item.sha256}  ${manual ? '' : 'artifacts/'}${item.name}`)
    }
    const index = downloadPage(manifest, { windowsMode })
    await writeFile(join(output, 'latest.json'), serialized, { flag: 'wx' })
    await writeFile(join(output, 'index.html'), index, { flag: 'wx' })
    sums.push(`${createHash('sha256').update(serialized).digest('hex')}  latest.json`)
    sums.push(`${createHash('sha256').update(index).digest('hex')}  index.html`)
    await writeFile(join(output, 'SHA256SUMS'), sums.join('\n') + '\n', { flag: 'wx' })
    return { output, manifest }
  } catch (error) {
    if (created) await rm(output, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) { console.log(usage); return }
  const result = await prepareUpdate(options)
  console.log(`[prepare-update] Prepared LibreTV ${result.manifest.version}: ${result.output}`)
  console.log('[prepare-update] Local staging only. No build, signing, network request or upload was performed.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[prepare-update] ${error.message}`)
    process.exitCode = 1
  })
}
