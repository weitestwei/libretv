#!/usr/bin/env node
/** Build and inspect a Debug APK only. No signing credentials or publishing. */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCommandSucceeded, assertDebugInspection, gradleCommand } from './check-quality.mjs'
import { extractDistribution } from './release-targets.mjs'
import { readVersions, root, verifyArtifacts, withoutSigningEnvironment } from './verify-release.mjs'

async function main() {
  const { distribution, args } = extractDistribution(process.argv.slice(2))
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/build-android-debug.mjs [--distribution legacy|github]')
    console.log('Builds fresh Web assets, assembles Debug and checks the selected package/version/Debug certificate. Never builds Release or publishes.')
    return
  }
  if (args.length !== 0) throw new Error('Only --distribution legacy|github is supported.')
  const env = withoutSigningEnvironment()
  const run = (command, commandArgs, cwd, label) => assertCommandSucceeded(spawnSync(command, commandArgs, {
    cwd, env, stdio: 'inherit', windowsHide: true
  }), label)
  console.log(`[android-debug] distribution=${distribution.name}; applicationId=${distribution.applicationId}; publishing=disabled`)
  run(process.execPath, [join(root, 'scripts/build-android-web.mjs')], root, 'Fresh Android Web assets')
  const invocation = gradleCommand('assembleDebug', process.platform, distribution.name)
  run(invocation.command, invocation.args, join(root, 'android'), 'Android Debug APK')
  const directory = join(root, 'android/app/build/outputs/apk/debug')
  const metadata = JSON.parse(readFileSync(join(directory, 'output-metadata.json'), 'utf8'))
  const versions = readVersions()
  if (metadata.applicationId !== distribution.applicationId || metadata.elements?.length !== 1 ||
      metadata.elements[0].versionName !== versions.android.versionName ||
      metadata.elements[0].versionCode !== versions.android.versionCode || metadata.elements[0].outputFile !== 'app-debug.apk') {
    throw new Error('Debug output metadata does not match the selected distribution and checkout version.')
  }
  const apk = join(directory, 'app-debug.apk')
  const report = await verifyArtifacts([apk], { mode: 'inspect', distribution: distribution.name })
  assertDebugInspection(report, apk, distribution.name)
  console.log(JSON.stringify(report, null, 2))
  console.log('[android-debug] Debug inspection passed. This is not a formally signed release or a device-upgrade verification.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`[android-debug] ${error.message}`); process.exitCode = 1 })
}
