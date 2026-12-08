#!/usr/bin/env node
/**
 * Inspect artifacts without executing them or opening signing keys.
 *   node scripts/verify-release.mjs [--signed | --unsigned] file.exe [file.apk ...]
 * --signed requires a verified signature and embedded version matching this checkout.
 * Output is an unsigned observation report, not a source/build provenance attestation.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { extractDistribution, getDistribution } from './release-targets.mjs'

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function readVersions() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const gradle = readFileSync(join(root, 'android/app/build.gradle.kts'), 'utf8')
  const versionName = gradle.match(/\bversionName\s*=\s*"([^"]+)"/)?.[1]
  const versionCode = Number(gradle.match(/\bversionCode\s*=\s*(\d+)/)?.[1])
  if (!pkg.version || !versionName || !Number.isSafeInteger(versionCode)) {
    throw new Error('Cannot read package/Android version metadata.')
  }
  return { desktop: pkg.version, android: { versionName, versionCode } }
}

export async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export function withoutSigningEnvironment(env = process.env) {
  // Do not copy signing credentials into inspection or unsigned build processes.
  return Object.fromEntries(Object.keys(env).filter((key) =>
    !/^(?:WIN_)?CSC_/i.test(key) &&
    !/^LIBRETV_RELEASE_/i.test(key) &&
    !/^(?:AZURE_|TRUSTED_SIGNING_|SIGNTOOL_|SM_|DIGICERT_|SIGNPATH_)/i.test(key) &&
    !/^ORG_GRADLE_PROJECT_release(?:Store|Key)/i.test(key)
  ).map((key) => [key, env[key]]))
}

function runTool(command, args, input) {
  return spawnSync(command, args, {
    cwd: root,
    env: withoutSigningEnvironment(),
    encoding: 'utf8',
    input,
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 4 * 1024 * 1024
  })
}

function inspectWindows(file) {
  if (process.platform !== 'win32') {
    return {
      signature: { supported: false, status: 'not-checked', reason: 'Windows Authenticode requires Windows PowerShell.' },
      version: { supported: false }
    }
  }
  // Pass artifact paths as JSON on stdin; no shell interpolation or credential arguments.
  const command = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$p = [Console]::In.ReadToEnd() | ConvertFrom-Json
$s = Get-AuthenticodeSignature -LiteralPath $p
$v = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($p)
$cert = $null
if ($s.SignerCertificate) {
  $h = [System.Security.Cryptography.SHA256]::Create()
  try { $digest = ([BitConverter]::ToString($h.ComputeHash($s.SignerCertificate.RawData))).Replace('-', '').ToLowerInvariant() }
  finally { $h.Dispose() }
  $cert = @{ subject = $s.SignerCertificate.Subject; issuer = $s.SignerCertificate.Issuer; sha1 = $s.SignerCertificate.Thumbprint; sha256 = $digest }
}
@{
  signature = @{ supported = $true; status = $s.Status.ToString(); certificate = $cert; timestampPresent = ($null -ne $s.TimeStamperCertificate); trustScope = 'Windows trust policy on this machine at inspection time' }
  version = @{ supported = $true; productVersion = $v.ProductVersion; fileVersion = $v.FileVersion; productName = $v.ProductName }
} | ConvertTo-Json -Depth 5 -Compress
`
  const result = runTool('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], JSON.stringify(file))
  if (result.error || result.status !== 0) {
    return {
      signature: { supported: false, status: 'not-checked', reason: 'PowerShell Authenticode inspection failed or timed out.' },
      version: { supported: false }
    }
  }
  try {
    return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim())
  } catch {
    return {
      signature: { supported: false, status: 'not-checked', reason: 'PowerShell returned unreadable inspection metadata.' },
      version: { supported: false }
    }
  }
}

function androidBuildTools() {
  const candidates = [process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME]
  const localProperties = join(root, 'android/local.properties')
  if (existsSync(localProperties)) {
    const sdk = readFileSync(localProperties, 'utf8').match(/^sdk\.dir\s*=\s*(.+)$/m)?.[1]
    if (sdk) candidates.push(sdk.trim().replace(/\\([\\: ])/g, '$1'))
  }
  if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'Android/Sdk'))
  for (const sdk of candidates.filter(Boolean)) {
    const tools = join(sdk, 'build-tools')
    if (!existsSync(tools)) continue
    const versions = readdirSync(tools).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const version of versions) {
      const dir = join(tools, version)
      const jar = join(dir, 'lib/apksigner.jar')
      const aapt2 = join(dir, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2')
      if (existsSync(jar) && existsSync(aapt2)) return { jar, aapt2 }
    }
  }
  return null
}

export function parseAndroidBadging(result) {
  const packageLine = result.stdout?.match(/^package: (.+)$/m)?.[1]
  const versionName = packageLine?.match(/\bversionName='([^']*)'/)?.[1]
  const versionCodeText = packageLine?.match(/\bversionCode='(\d+)'/)?.[1]
  const applicationId = packageLine?.match(/\bname='([^']+)'/)?.[1]
  if (result.error || result.status !== 0 || !versionName || !versionCodeText || !applicationId) {
    return { supported: false, reason: 'aapt2 could not read APK version metadata.' }
  }
  // Successful `aapt2 dump badging` emits this line iff FLAG_DEBUGGABLE is set.
  return {
    supported: true, versionName, versionCode: Number(versionCodeText), applicationId,
    debuggable: /^application-debuggable(?:\s|:|$)/m.test(result.stdout)
  }
}

function inspectAndroid(file) {
  const tools = androidBuildTools()
  if (!tools) {
    return {
      signature: { supported: false, status: 'not-checked', reason: 'Android SDK build-tools with apksigner.jar and aapt2 were not found.' },
      version: { supported: false }
    }
  }
  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    : 'java'
  const signed = runTool(java, ['-jar', tools.jar, 'verify', '--verbose', '--print-certs', file])
  const badging = runTool(tools.aapt2, ['dump', 'badging', file])
  const certificates = [...(signed.stdout || '').matchAll(/^Signer #(\d+) certificate DN: (.+)$/gm)].map((match) => {
    const number = match[1]
    return {
      subject: match[2].trim(),
      sha256: signed.stdout.match(new RegExp(`^Signer #${number} certificate SHA-256 digest: ([a-fA-F0-9]+)`, 'm'))?.[1]?.toLowerCase() ?? null
    }
  })
  const schemes = Object.fromEntries([...(signed.stdout || '').matchAll(/^Verified using (v[\d.]+) scheme[^\r\n]*: (true|false)/gm)].map((match) => [match[1], match[2] === 'true']))
  const signature = signed.error
    ? { supported: false, status: 'not-checked', reason: 'apksigner could not run or timed out.' }
    : {
        supported: true,
        status: signed.status === 0 ? 'verified' : 'failed',
        exitCode: signed.status,
        certificates,
        debugCertificate: certificates.some((cert) => /(?:^|,\s*)CN=Android Debug(?:,|$)/i.test(cert.subject)),
        schemes,
        trustScope: 'APK integrity verified by apksigner; signer ownership is not independently attested'
      }
  return { signature, version: parseAndroidBadging(badging) }
}

function sameVersion(observed, expected) {
  return typeof observed === 'string' && observed.trim().replace(/(?:\.0)+$/, '') === expected.replace(/(?:\.0)+$/, '')
}

export function exactWindowsVersion(version, expected) {
  return version?.supported === true &&
    [expected, `${expected}.0`].includes(version.productVersion) &&
    [expected, `${expected}.0`].includes(version.fileVersion)
}

/** The optional inspectors are for synthetic offline tests; the CLI always uses real tools. */
export async function verifyArtifacts(files, { mode = 'inspect', versions = readVersions(), distribution = 'legacy' } = {}, inspectors = {}) {
  if (!['inspect', 'signed', 'unsigned', 'unsigned-manual'].includes(mode)) throw new Error('Unknown artifact verification mode.')
  const target = getDistribution(distribution)
  if (mode === 'unsigned-manual' && target.name !== 'github') throw new Error('Manual unsigned releases require the github distribution.')
  if (files.length === 0) throw new Error('No artifacts were supplied for verification.')
  const artifacts = []
  const failures = []
  for (const supplied of files) {
    const file = resolve(supplied)
    const stats = statSync(file)
    if (!stats.isFile()) throw new Error('An artifact path is not a regular file.')
    const format = extname(file).toLowerCase()
    if (!['.exe', '.apk'].includes(format)) throw new Error('Only .exe and .apk artifact inspection is supported.')
    const observed = format === '.exe'
      ? await (inspectors.inspectWindows ?? inspectWindows)(file)
      : await (inspectors.inspectAndroid ?? inspectAndroid)(file)
    const expectedVersion = format === '.exe' ? versions.desktop : versions.android.versionName
    const observedVersion = format === '.exe' ? observed.version?.productVersion : observed.version?.versionName
    const versionMatches = mode === 'unsigned-manual' && format === '.exe'
      ? exactWindowsVersion(observed.version, expectedVersion)
      : sameVersion(observedVersion, expectedVersion) &&
        (format !== '.apk' || observed.version?.versionCode === versions.android.versionCode)
    const applicationIdMatches = format !== '.apk' || observed.version?.applicationId === target.applicationId
    const artifact = {
      path: file,
      bytes: stats.size,
      sha256: await sha256(file),
      format: format.slice(1),
      expectedVersion,
      versionMatches,
      ...(format === '.apk' ? { expectedApplicationId: target.applicationId, applicationIdMatches } : {}),
      ...observed
    }
    artifacts.push(artifact)
    if (!applicationIdMatches) failures.push(`${file}: APK application ID does not match the ${target.name} distribution or could not be inspected.`)
    if (mode === 'signed') {
      if (observed.signature?.supported !== true || observed.signature.status !== (format === '.exe' ? 'Valid' : 'verified')) {
        failures.push(`${file}: signature verification did not pass.`)
      }
      if (format === '.apk' && (observed.signature?.debugCertificate !== false || !observed.signature?.certificates?.length || observed.version?.debuggable !== false)) {
        failures.push(`${file}: a non-debug APK build and signer could not be established.`)
      }
      if (!versionMatches) failures.push(`${file}: embedded version does not match this checkout or could not be inspected.`)
    } else if (mode === 'unsigned-manual') {
      if (format !== '.exe') failures.push(`${file}: unsigned-manual accepts Windows EXE artifacts only.`)
      if (observed.signature?.supported !== true || observed.signature.status !== 'NotSigned' ||
          observed.signature.certificate !== null || observed.signature.timestampPresent !== false) {
        failures.push(`${file}: manual distribution requires NotSigned with no signing or timestamp certificate.`)
      }
      if (!versionMatches || stats.size < 1) failures.push(`${file}: manual distribution requires an exact readable EXE product/file version and nonempty bytes.`)
    } else if (mode === 'unsigned') {
      if (!observed.signature?.supported || !['NotSigned', 'failed'].includes(observed.signature.status)) {
        failures.push(`${file}: an unsigned artifact could not be established.`)
      }
      // APK verification failure alone cannot establish that the APK is unsigned.
      if (format === '.apk') failures.push(`${file}: unsigned APK classification is not supported; use a debug build for local tests.`)
    }
  }
  return {
    schemaVersion: 1,
    inspectedAt: new Date().toISOString(),
    mode,
    distribution: target.name,
    ...(mode === 'unsigned-manual' ? { buildClassification: 'manual-unsigned-release' } : {}),
    versions,
    passed: mode === 'inspect' ? null : failures.length === 0,
    artifacts,
    failures,
    provenance: {
      attestation: 'not-provided',
      statement: 'This unsigned report records local hashes, embedded metadata and signature checks. It does not prove the source revision, reproducibility, or ownership/approval of the signing certificate.'
    }
  }
}

async function main() {
  const { args, distribution } = extractDistribution(process.argv.slice(2))
  if (args.includes('--help')) {
    console.log('Usage: node scripts/verify-release.mjs [--signed | --unsigned | --unsigned-manual] [--distribution legacy|github] file.exe [file.apk ...]')
    return
  }
  const flags = args.filter((arg) => arg.startsWith('--'))
  if (flags.some((flag) => !['--signed', '--unsigned', '--unsigned-manual'].includes(flag)) || new Set(flags).size !== flags.length || flags.length > 1) {
    throw new Error('Choose at most one verification policy: --signed, --unsigned or --unsigned-manual.')
  }
  const files = args.filter((arg) => !arg.startsWith('--'))
  const report = await verifyArtifacts(files, { mode: flags[0]?.slice(2) || 'inspect', distribution: distribution.name })
  console.log(JSON.stringify(report, null, 2))
  if (report.passed === false) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error('[verify-release] Inspection failed. Check artifact paths and local verification tools.')
    process.exitCode = 1
  })
}
