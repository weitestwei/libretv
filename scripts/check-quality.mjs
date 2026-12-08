#!/usr/bin/env node
/** Local, non-publishing quality gate. No formal signing or real-content tests. */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyArtifacts, withoutSigningEnvironment } from './verify-release.mjs'
import { extractDistribution, getDistribution } from './release-targets.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const android = join(root, 'android')
const desktopFiles = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']
const webDirectory = 'android/app/src/main/assets/web'
const testResults = 'android/app/build/test-results/testDebugUnitTest'
const apkDirectory = 'android/app/build/outputs/apk/debug'
const debugApk = `${apkDirectory}/app-debug.apk`

const usage = 'Usage: npm run verify -- [--desktop-only | --help] [--distribution=legacy|github]'

export function parseArgs(args) {
  const { distribution, args: rest } = extractDistribution(args)
  if (rest.length === 1 && rest[0] === '--help') return { help: true, desktopOnly: false, distribution: distribution.name }
  if (rest.length === 0) return { help: false, desktopOnly: false, distribution: distribution.name }
  if (rest.length === 1 && rest[0] === '--desktop-only') return { help: false, desktopOnly: true, distribution: distribution.name }
  throw new Error(usage)
}

export function gradleCommand(task, platform = process.platform, distribution = 'legacy') {
  if (!['testDebugUnitTest', 'assembleDebug'].includes(task)) throw new Error('Only Debug verification tasks are allowed.')
  const target = getDistribution(distribution)
  const args = ['--no-daemon', '--console=plain', '-PincludeNetworkTests=false', `-Pdistribution=${target.name}`]
  if (target.updateUrl) args.push(`-PupdateUrl=${target.updateUrl}`)
  args.push(task)
  return platform === 'win32'
    ? { command: 'cmd.exe', args: ['/d', '/s', '/c', `gradlew.bat ${args.join(' ')}`] }
    : { command: 'sh', args: ['./gradlew', ...args] }
}

export function assertCommandSucceeded(result, label) {
  if (result.error) throw new Error(`${label}: could not start (${result.error.code || result.error.message}).`)
  if (result.signal) throw new Error(`${label}: terminated by ${result.signal}.`)
  if (result.status !== 0) throw new Error(`${label}: exited with status ${result.status ?? 'unknown'}.`)
}

export function assertDebugInspection(report, apk, distribution = 'legacy') {
  const target = getDistribution(distribution)
  const artifact = report?.artifacts?.[0]
  if (report?.mode !== 'inspect' || report?.artifacts?.length !== 1 ||
      artifact?.format !== 'apk' || typeof artifact.path !== 'string' || resolve(artifact.path) !== resolve(apk) ||
      !artifact.version?.supported || artifact.versionMatches !== true ||
      artifact.version.applicationId !== target.applicationId || artifact.version.debuggable !== true ||
      !artifact.signature?.supported || artifact.signature.status !== 'verified' ||
      artifact.signature.debugCertificate !== true) {
    throw new Error(`Debug APK inspect did not establish package ${target.applicationId}, a matching version, debuggable=true and a verified Android Debug signature. Check the Android SDK build-tools and inspection report.`)
  }
}

export function androidSdkCandidates(env, localProperties = '') {
  const sdk = localProperties.match(/^sdk\.dir\s*=\s*(.+)$/m)?.[1]
  return [
    env.ANDROID_SDK_ROOT,
    env.ANDROID_HOME,
    sdk?.trim().replace(/\\([\\: ])/g, '$1'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android/Sdk')
  ].filter(Boolean)
}

function isDirectory(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

function requireFile(relative) {
  const path = resolve(root, relative)
  let stats
  try { stats = statSync(path) } catch { /* Report a missing artifact below. */ }
  if (!stats?.isFile() || stats.size === 0) throw new Error(`Missing or empty required artifact: ${relative}`)
  return path
}

function requireTestResults() {
  const directory = join(root, testResults)
  if (!isDirectory(directory)) throw new Error(`Missing Android Debug unit-test results: ${testResults}`)
  const reports = readdirSync(directory).filter((file) => /^TEST-.+\.xml$/.test(file))
  if (reports.length === 0) throw new Error(`No Android Debug unit-test XML reports were produced: ${testResults}`)
  for (const report of reports) requireFile(`${testResults}/${report}`)
}

function androidPreflight(env) {
  requireFile(`android/${process.platform === 'win32' ? 'gradlew.bat' : 'gradlew'}`)
  const properties = join(android, 'local.properties')
  const sdk = androidSdkCandidates(env, existsSync(properties) ? readFileSync(properties, 'utf8') : '')
    .find((candidate) => isDirectory(join(candidate, 'platforms')) && isDirectory(join(candidate, 'build-tools')))
  if (!sdk) {
    throw new Error('Android SDK with platforms/ and build-tools/ was not found. Set ANDROID_HOME / ANDROID_SDK_ROOT or android/local.properties sdk.dir. For an intentionally desktop-only CI run, use npm run verify -- --desktop-only. Android verification was NOT passed.')
  }
}

function run(command, args, cwd, env, label) {
  assertCommandSucceeded(spawnSync(command, args, {
    cwd, env, stdio: 'inherit', windowsHide: true
  }), label)
}

export function verificationSteps({ desktopOnly = false, distribution = 'legacy', env = withoutSigningEnvironment() } = {}) {
  const target = getDistribution(distribution)
  const npmCli = env.npm_execpath
  if (!npmCli) throw new Error('Run this gate with npm run verify so the current npm CLI can be reused on every platform.')
  const npm = (script, args = []) => run(process.execPath, [npmCli, 'run', script, ...args], root, env, script)
  const gradle = (task) => {
    const invocation = gradleCommand(task, process.platform, target.name)
    run(invocation.command, invocation.args, android, env, task)
  }
  return [
    ...(!desktopOnly ? [{ label: 'Android SDK preflight', action: () => androidPreflight(env) }] : []),
    { label: 'Static types', action: () => npm('typecheck') },
    { label: 'Default offline Vitest suite', action: () => npm('test', ['--', '--config', 'vitest.config.mts']) },
    { label: 'Quality-gate unit tests', action: () => npm('test:quality') },
    {
      label: 'Desktop build', action: () => {
        rmSync(join(root, 'out'), { recursive: true, force: true })
        npm('build')
        for (const file of desktopFiles) requireFile(file)
      }
    },
    ...(!desktopOnly ? [
      {
        label: 'Fresh Android Web assets', action: () => {
          rmSync(join(root, webDirectory), { recursive: true, force: true })
          npm('build:android:web')
          requireFile(`${webDirectory}/index.html`)
        }
      },
      {
        label: 'Android Debug unit tests (network tests disabled)', action: () => {
          rmSync(join(root, testResults), { recursive: true, force: true })
          gradle('testDebugUnitTest')
          requireTestResults()
        }
      },
      {
        label: 'Android Debug APK', action: () => {
          rmSync(join(root, apkDirectory), { recursive: true, force: true })
          gradle('assembleDebug')
          requireFile(debugApk)
        }
      },
      {
        label: 'Debug APK inspect (verify-release.mjs)', action: async () => {
          const apk = requireFile(debugApk)
          const report = await verifyArtifacts([apk], { mode: 'inspect', distribution: target.name })
          console.log(JSON.stringify(report, null, 2))
          assertDebugInspection(report, apk, target.name)
        }
      }
    ] : [])
  ]
}

export async function runSteps(steps) {
  for (const { label, action } of steps) {
    console.log(`[verify] START ${label}`)
    try {
      await action()
    } catch (error) {
      throw new Error(`${label}: ${error.message}`, { cause: error })
    }
    console.log(`[verify] PASS ${label}`)
  }
}

async function main() {
  const { help, desktopOnly, distribution } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log(usage)
    console.log('Default: types, offline Vitest, gate unit tests, desktop build, fresh Android Web assets, Gradle Debug unit tests + APK, and Debug APK inspect.')
    console.log('--distribution selects legacy (default) or github for Android package and update source verification.')
    console.log('--desktop-only explicitly skips every Android step for CI without an Android SDK. No release signing or publishing is performed.')
    return
  }
  console.log(`[verify] Mode: ${desktopOnly ? 'desktop-only; Android checks explicitly SKIPPED' : 'desktop + Android Debug'}; distribution=${distribution}. No formal signing or publishing.`)
  await runSteps(verificationSteps({ desktopOnly, distribution }))
  console.log(`[verify] PASS ${desktopOnly ? 'desktop-only verification (Android NOT verified)' : 'desktop + Android Debug verification'}; distribution=${distribution}.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[verify] FAIL ${error.message}`)
    process.exitCode = 1
  })
}
