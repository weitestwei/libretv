#!/usr/bin/env node
/**
 * Formal Android release with credentials injected through the four LIBRETV_RELEASE_*
 * environment variables. No key is created or inspected. For local builds/tests use
 * assembleDebug/testDebugUnitTest. Direct Gradle releases also accept -Prelease... .
 *   node scripts/build-android-release.mjs [--check] [--distribution=legacy|github]
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readVersions, root, verifyArtifacts, withoutSigningEnvironment } from './verify-release.mjs'
import { extractDistribution, getDistribution } from './release-targets.mjs'

const usage = 'Usage: node scripts/build-android-release.mjs [--check | --help] [--distribution=legacy|github]'

export function parseReleaseArgs(args) {
  const { distribution, args: rest } = extractDistribution(args)
  if (rest.length === 1 && rest[0] === '--help') return { help: true, check: false, distribution: distribution.name }
  if (rest.length === 0) return { help: false, check: false, distribution: distribution.name }
  if (rest.length === 1 && rest[0] === '--check') return { help: false, check: true, distribution: distribution.name }
  throw new Error(`${usage}. Signing secrets must be injected through the environment.`)
}

export function releaseGradleCommand(distribution = 'legacy', platform = process.platform) {
  const target = getDistribution(distribution)
  const args = ['--no-daemon', '--console=plain', `-Pdistribution=${target.name}`]
  if (target.updateUrl) args.push(`-PupdateUrl=${target.updateUrl}`)
  args.push('assembleRelease')
  return platform === 'win32'
    ? { command: 'cmd.exe', args: ['/d', '/s', '/c', `gradlew.bat ${args.join(' ')}`] }
    : { command: 'sh', args: ['./gradlew', ...args] }
}

export function assertReleaseMetadata(metadata, versions, distribution = 'legacy') {
  const target = getDistribution(distribution)
  if (!Array.isArray(metadata?.elements) || metadata.elements.length !== 1) {
    throw new Error('Expected exactly one Android release APK in output-metadata.json.')
  }
  const output = metadata.elements[0]
  if (metadata.applicationId !== target.applicationId ||
      output?.versionName !== versions.android.versionName || output?.versionCode !== versions.android.versionCode ||
      typeof output.outputFile !== 'string' || basename(output.outputFile) !== output.outputFile ||
      !/^[^/\\]+\.apk$/.test(output.outputFile)) {
    throw new Error(`Android output metadata does not match package ${target.applicationId}, the expected version or APK path.`)
  }
  return output
}

export function assertReleaseInspection(report, apk, distribution = 'legacy') {
  const target = getDistribution(distribution)
  const artifact = report?.artifacts?.[0]
  if (report?.mode !== 'signed' || report.passed !== true || report.artifacts?.length !== 1 ||
      artifact?.format !== 'apk' || typeof artifact.path !== 'string' || resolve(artifact.path) !== resolve(apk) ||
      !artifact.version?.supported || artifact.versionMatches !== true ||
      artifact.version.applicationId !== target.applicationId || artifact.version.debuggable !== false ||
      !artifact.signature?.supported || artifact.signature.status !== 'verified' ||
      artifact.signature.debugCertificate !== false || !artifact.signature.certificates?.length) {
    throw new Error(`Formal Android release inspection did not establish package ${target.applicationId}, a matching version, debuggable=false and a verified non-debug signer. This APK is not a verified release.`)
  }
}

function preflight() {
  const required = ['LIBRETV_RELEASE_STORE_FILE', 'LIBRETV_RELEASE_STORE_PASSWORD', 'LIBRETV_RELEASE_KEY_ALIAS', 'LIBRETV_RELEASE_KEY_PASSWORD']
  if (!required.every((name) => Object.hasOwn(process.env, name))) {
    throw new Error('Formal Android release requires externally injected LIBRETV_RELEASE_STORE_FILE, LIBRETV_RELEASE_STORE_PASSWORD, LIBRETV_RELEASE_KEY_ALIAS and LIBRETV_RELEASE_KEY_PASSWORD. No build was started. Use assembleDebug for local tests.')
  }
  const versions = readVersions()
  if (versions.desktop !== versions.android.versionName) throw new Error('Desktop and Android version names differ. No build was started.')
  return versions
}

function runQuiet(command, args, cwd, env, label) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    // Gradle and signing tools may include credential arguments in their diagnostics.
    child.stdout.resume()
    child.stderr.resume()
    child.once('error', () => reject(new Error(`${label} could not start.`)))
    child.once('exit', (code) => code === 0 ? resolveRun() : reject(new Error(`${label} failed. Raw output is suppressed to protect signing credentials; no verified release was produced.`)))
  })
}

async function main() {
  const { help, check, distribution } = parseReleaseArgs(process.argv.slice(2))
  if (help) {
    console.log(usage)
    console.log('Requires all four LIBRETV_RELEASE_* signing variables injected externally. --check does not build, run Gradle or inspect keys.')
    return
  }
  const target = getDistribution(distribution)
  const versions = preflight()
  console.log(`[android-release] mode=formal-signed-release; distribution=${target.name}; applicationId=${target.applicationId}; versionName=${versions.android.versionName}; versionCode=${versions.android.versionCode}; publishing=disabled`)
  if (check) {
    console.log('[android-release] Signing variable presence passed. Gradle validates nonblank configuration and signing; apksigner validates output. No credentials were read or keys inspected by this preflight.')
    return
  }
  console.log('[android-release] Building Android web assets. Raw tool output is suppressed to protect credentials.')
  await runQuiet(process.execPath, [join(root, 'scripts/build-android-web.mjs')], root, withoutSigningEnvironment(), 'Android web build')
  console.log('[android-release] Assembling with external release signing.')
  const env = { ...process.env }
  delete env.DEBUG
  delete env.ELECTRON_BUILDER_DEBUG
  if (target.updateUrl) env.LIBRETV_UPDATE_URL = target.updateUrl
  const android = join(root, 'android')
  const invocation = releaseGradleCommand(target.name)
  await runQuiet(invocation.command, invocation.args, android, env, 'Android release assembly')
  const apkDir = join(android, 'app/build/outputs/apk/release')
  const metadata = JSON.parse(readFileSync(join(apkDir, 'output-metadata.json'), 'utf8'))
  const output = assertReleaseMetadata(metadata, versions, target.name)
  const base = join(root, 'release/android-signed')
  mkdirSync(base, { recursive: true })
  const outDir = mkdtempSync(join(base, `${target.name === 'github' ? 'github-' : ''}${versions.android.versionName}-`))
  const artifact = join(outDir, `LibreTV-Android-${versions.android.versionName}.apk`)
  copyFileSync(join(apkDir, output.outputFile), artifact)
  const report = await verifyArtifacts([artifact], { mode: 'signed', versions, distribution: target.name })
  report.buildClassification = 'formal-signed-release'
  report.publishing = 'disabled'
  const manifest = join(outDir, 'release-manifest.json')
  writeFileSync(manifest, JSON.stringify(report, null, 2) + '\n')
  for (const result of report.artifacts) {
    console.log(`[android-release] ${result.path}\n  SHA256=${result.sha256}\n  applicationId=${result.version.applicationId ?? 'unavailable'}; versionName=${result.version.versionName ?? 'unavailable'}; versionCode=${result.version.versionCode ?? 'unavailable'}; signature=${result.signature.status}`)
  }
  console.log(`[android-release] Unsigned local verification manifest: ${manifest}`)
  assertReleaseInspection(report, artifact, target.name)
  console.log('[android-release] Package/signature/version policy passed. The manifest is an observation report, not a source/build provenance attestation.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[android-release] ${error.message}`)
    process.exitCode = 1
  })
}
