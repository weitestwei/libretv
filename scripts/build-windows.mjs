#!/usr/bin/env node
/** Explicit Windows packaging modes. Never publishes; signing is externally injected only for --release. */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readVersions, root, verifyArtifacts, withoutSigningEnvironment } from './verify-release.mjs'
import { extractDistribution, getDistribution, GITHUB_UPDATE_URL } from './release-targets.mjs'

const self = fileURLToPath(import.meta.url)
const MODES = Object.freeze({
  '--release': { verificationMode: 'signed', classification: 'formal-signed-release', directory: 'windows-signed' },
  '--unsigned': { verificationMode: 'unsigned', classification: 'local-unsigned-test', directory: 'windows-test' },
  '--unsigned-manual': { verificationMode: 'unsigned-manual', classification: 'manual-unsigned-release', directory: 'windows-unsigned-manual' }
})

export function parseWindowsArgs(supplied) {
  const { args, distribution: extracted } = extractDistribution(supplied)
  if (args.length === 1 && args[0] === '--help') return { help: true }
  const modes = args.filter((arg) => Object.hasOwn(MODES, arg))
  if (modes.length !== 1 || args.some((arg) => !Object.hasOwn(MODES, arg) && arg !== '--check') || new Set(args).size !== args.length) {
    throw new Error('Choose exactly one Windows build mode: --unsigned (local test), --unsigned-manual (manual unsigned distribution), or --release (formal signed release).')
  }
  const mode = modes[0]
  const explicitDistribution = supplied.some((arg) => arg === '--distribution' || arg.startsWith('--distribution='))
  if (mode === '--unsigned-manual' && explicitDistribution && extracted.name !== 'github') {
    throw new Error('--unsigned-manual requires the github distribution.')
  }
  return { mode, check: args.includes('--check'), distribution: mode === '--unsigned-manual' ? getDistribution('github') : extracted }
}

export function windowsBuildEnvironment(mode, distribution, supplied = process.env) {
  if (!Object.hasOwn(MODES, mode)) throw new Error('Invalid Windows build mode.')
  const target = getDistribution(distribution)
  if (mode === '--unsigned-manual' && target.name !== 'github') throw new Error('Manual unsigned releases require the github distribution.')
  const env = mode === '--release' ? { ...supplied } : withoutSigningEnvironment(supplied)
  // Pin every worker mode, including legacy builds with an explicitly supplied update URL.
  env.LIBRETV_WINDOWS_UPDATE_MODE = mode === '--unsigned-manual' ? 'manual' : 'signed'
  env.LIBRETV_UPDATE_URL = target.name === 'github' ? GITHUB_UPDATE_URL : (supplied.LIBRETV_UPDATE_URL ?? '')
  delete env.DEBUG
  delete env.ELECTRON_BUILDER_DEBUG
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  return env
}

/** electron-builder 26.18 supports resource editing independently of signExecutable. */
export function windowsBuildConfiguration(mode, outDir) {
  if (!Object.hasOwn(MODES, mode)) throw new Error('Invalid Windows build mode.')
  const signed = mode === '--release'
  const label = mode === '--unsigned-manual' ? 'UNSIGNED-MANUAL' : 'UNSIGNED-TEST'
  return {
    forceCodeSigning: signed,
    publish: null,
    directories: { output: outDir },
    electronDist: join(root, 'node_modules', 'electron', 'dist'),
    win: {
      forceCodeSigning: signed,
      signAndEditExecutable: mode !== '--unsigned',
      signExecutable: signed,
      ...(signed ? { signtoolOptions: { signingHashAlgorithms: ['sha256'] } } : {
        // Null replaces configured signing backends, including custom sign callbacks.
        cscLink: null, azureSignOptions: null, signtoolOptions: null
      })
    },
    ...(signed ? {} : {
      cscLink: null,
      nsis: { artifactName: `\${productName}-Setup-\${version}-${label}.\${ext}` },
      portable: { artifactName: `\${productName}-Portable-\${version}-${label}.\${ext}` }
    })
  }
}

function preflight(mode) {
  if (mode === '--release') {
    const has = (name) => Object.hasOwn(process.env, name)
    if (!(has('WIN_CSC_LINK') || has('CSC_LINK')) || !(has('WIN_CSC_KEY_PASSWORD') || has('CSC_KEY_PASSWORD'))) {
      throw new Error('Formal Windows release requires externally injected WIN_CSC_LINK (or CSC_LINK) and WIN_CSC_KEY_PASSWORD (or CSC_KEY_PASSWORD). No build was started.')
    }
  }
  if (process.platform !== 'win32') throw new Error('Windows builds and Authenticode verification require a Windows host.')
  const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference = "Stop"; $null = Get-Command Get-AuthenticodeSignature'], {
    env: withoutSigningEnvironment(), windowsHide: true, stdio: 'ignore', timeout: 15000
  })
  if (check.error || check.status !== 0) throw new Error('Windows PowerShell Authenticode verification is unavailable. No build was started.')
  return readVersions()
}

function pinWorkerEnvironment(mode, distribution) {
  const env = windowsBuildEnvironment(mode, distribution, process.env)
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(env, name)) delete process.env[name]
  }
  Object.assign(process.env, env)
}

async function worker(mode, outDir, distribution) {
  pinWorkerEnvironment(mode, distribution)
  preflight(mode)
  // The API does not auto-load electron-builder.env; signing is injected externally.
  const { build: buildApp } = await import('electron-vite')
  const { default: builder } = await import('electron-builder')
  process.chdir(root)
  await buildApp()
  // A build configuration may load dotenv; pin the mode and remove signing names again.
  pinWorkerEnvironment(mode, distribution)
  let appExecutable
  const files = await builder.build({
    projectDir: root,
    targets: builder.Platform.WINDOWS.createTarget(['nsis', 'portable'], builder.Arch.x64),
    publish: 'never',
    config: {
      ...windowsBuildConfiguration(mode, outDir),
      afterPack(context) {
        appExecutable = join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
      }
    }
  })
  const artifacts = files.filter((file) => file.toLowerCase().endsWith('.exe'))
  if (!appExecutable || artifacts.length < 2) throw new Error('Windows packaging did not produce both installer and portable artifacts.')
  writeFileSync(join(outDir, 'build-outputs.json'), JSON.stringify({ artifacts: [...new Set([...artifacts, appExecutable])] }, null, 2) + '\n')
}

function buildInChild(mode, outDir, distribution) {
  const env = windowsBuildEnvironment(mode, distribution)
  return new Promise((resolveBuild, reject) => {
    const child = spawn(process.execPath, [self, '--worker', mode, outDir, distribution], {
      cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
    // Third-party output can contain credential paths or signing arguments.
    child.stdout.resume()
    child.stderr.resume()
    child.once('error', () => reject(new Error('Could not start Windows build worker.')))
    child.once('exit', (code) => code === 0 ? resolveBuild() : reject(new Error('Windows packaging failed. Raw packaging output is suppressed to protect signing credentials; no verified release was produced.')))
  })
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--worker') {
    if (args.length !== 4 || !Object.hasOwn(MODES, args[1])) throw new Error('Invalid build worker arguments.')
    return worker(args[1], resolve(args[2]), getDistribution(args[3]).name)
  }
  const { mode, check, distribution, help } = parseWindowsArgs(args)
  if (help) {
    console.log('Usage: node scripts/build-windows.mjs (--unsigned | --unsigned-manual | --release) [--distribution legacy|github] [--check]')
    console.log('--unsigned: local UNSIGNED-TEST packages; --unsigned-manual: GitHub UNSIGNED-MANUAL packages with exact version resources; --release: valid external Authenticode signing required.')
    console.log('--check: preflight only; does not build or create artifacts. All builds disable publishing.')
    return
  }
  const versions = preflight(mode)
  const policy = MODES[mode]
  console.log(`[windows] mode=${policy.classification}; distribution=${distribution.name}; packageVersion=${versions.desktop}; publishing=disabled`)
  if (check) {
    console.log('[windows] Preflight passed. Signatures and embedded versions are checked after packaging.')
    return
  }
  const base = join(root, 'release', policy.directory)
  mkdirSync(base, { recursive: true })
  const outDir = mkdtempSync(join(base, `${versions.desktop}-`))
  console.log(`[windows] Building installer and portable packages in ${outDir}`)
  console.log('[windows] Raw tool output is suppressed to protect credentials. Verification results follow after packaging.')
  await buildInChild(mode, outDir, distribution.name)
  const outputs = JSON.parse(readFileSync(join(outDir, 'build-outputs.json'), 'utf8'))
  const report = await verifyArtifacts(outputs.artifacts, { mode: policy.verificationMode, distribution: distribution.name, versions })
  report.buildClassification = policy.classification
  report.publishing = 'disabled'
  const manifest = join(outDir, 'release-manifest.json')
  writeFileSync(manifest, JSON.stringify(report, null, 2) + '\n')
  for (const artifact of report.artifacts) {
    console.log(`[windows] ${artifact.path}\n  SHA256=${artifact.sha256}\n  packageVersion=${artifact.expectedVersion}; embeddedProductVersion=${artifact.version.productVersion ?? 'unavailable'}; signature=${artifact.signature.status}`)
  }
  console.log(`[windows] Local verification manifest: ${manifest}`)
  if (!report.passed) throw new Error('Artifact signature/version policy failed. See release-manifest.json; these artifacts are not a verified release.')
  if (mode === '--unsigned') console.log('[windows] Local unsigned test build complete. Executable metadata may retain the Electron runtime version because resource editing was skipped.')
  else if (mode === '--unsigned-manual') console.log('[windows] UNSIGNED-MANUAL / 手动未签名分发：仅供手动安装，不启用 Windows 自动安装。')
  else console.log('[windows] Signature/version policy passed. The manifest is an observation report, not a source/build provenance attestation.')
}

if (process.argv[1] && resolve(process.argv[1]) === self) {
  main().catch((error) => {
    console.error(process.argv[2] === '--worker' ? '[windows] Build worker failed.' : `[windows] ${error.message}`)
    process.exitCode = 1
  })
}
