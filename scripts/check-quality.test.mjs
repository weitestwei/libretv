import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import {
  androidSdkCandidates, assertCommandSucceeded, assertDebugInspection,
  gradleCommand, parseArgs, runSteps, verificationSteps
} from './check-quality.mjs'
import {
  assertReleaseInspection, assertReleaseMetadata, parseReleaseArgs, releaseGradleCommand
} from './build-android-release.mjs'

const env = { npm_execpath: '/test-tools/npm-cli.js' }
const githubUrl = 'https://weitestwei.github.io/libretv/latest.json'
const applicationIds = { legacy: 'com.libretv.mobile', github: 'io.github.weitestwei.libretv' }
const versions = { desktop: '0.6.5', android: { versionName: '0.6.5', versionCode: 17 } }

function inspection(apk, distribution = 'legacy', debug = true) {
  return {
    mode: debug ? 'inspect' : 'signed', passed: debug ? null : true,
    artifacts: [{
      path: apk, format: 'apk', versionMatches: true,
      version: { supported: true, applicationId: applicationIds[distribution], debuggable: debug },
      signature: {
        supported: true, status: 'verified', debugCertificate: debug,
        certificates: [{ subject: debug ? 'CN=Android Debug' : 'CN=Release Test Fixture' }]
      }
    }]
  }
}

function outputMetadata(distribution = 'legacy') {
  return {
    applicationId: applicationIds[distribution],
    elements: [{ ...versions.android, outputFile: 'app-release.apk' }]
  }
}

test('the default gate requires Android and legacy; desktop-only must be explicit', () => {
  assert.deepEqual(parseArgs([]), { help: false, desktopOnly: false, distribution: 'legacy' })
  assert.deepEqual(parseArgs(['--desktop-only']), { help: false, desktopOnly: true, distribution: 'legacy' })
  assert.equal(parseArgs(['--help']).help, true)
  for (const args of [['--skip-android'], ['--desktop-only', '--desktop-only'], ['--help', '--desktop-only'], ['assembleRelease']]) {
    assert.throws(() => parseArgs(args), /Usage:/)
  }
})

test('gate and release CLI accept both distribution forms and retain strict command options', () => {
  for (const distribution of ['legacy', 'github']) {
    for (const selection of [[`--distribution=${distribution}`], ['--distribution', distribution]]) {
      assert.deepEqual(parseArgs(selection), { help: false, desktopOnly: false, distribution })
      assert.deepEqual(parseArgs(['--desktop-only', ...selection]), { help: false, desktopOnly: true, distribution })
      assert.deepEqual(parseReleaseArgs(selection), { help: false, check: false, distribution })
      assert.deepEqual(parseReleaseArgs([...selection, '--check']), { help: false, check: true, distribution })
    }
  }
  assert.deepEqual(parseReleaseArgs([]), { help: false, check: false, distribution: 'legacy' })
  assert.equal(parseReleaseArgs(['--help', '--distribution=github']).help, true)
  for (const parse of [parseArgs, parseReleaseArgs]) {
    for (const args of [
      ['--distribution'], ['--distribution='], ['--distribution=other'], ['--distribution', '--help'],
      ['--distribution=github', '--distribution=github'], ['--distribution=github', '--distribution', 'legacy'],
      ['--distribution=github & other'], ['-Pdistribution=github'], ['--package=io.example.other']
    ]) {
      assert.throws(() => parse(args), /Distribution|distribution|Supply distribution|Usage:/)
    }
  }
  for (const args of [['--check', '--check'], ['--help', '--check'], ['assembleRelease'], ['--update-url=https://elsewhere.example/latest.json']]) {
    assert.throws(() => parseReleaseArgs(args), /Usage:/)
  }
})

test('Windows invokes gradlew.bat through cmd; other platforms use the wrapper through sh', () => {
  assert.deepEqual(gradleCommand('testDebugUnitTest', 'win32'), {
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', 'gradlew.bat --no-daemon --console=plain -PincludeNetworkTests=false -Pdistribution=legacy testDebugUnitTest']
  })
  for (const platform of ['linux', 'darwin']) {
    assert.deepEqual(gradleCommand('assembleDebug', platform), {
      command: 'sh', args: ['./gradlew', '--no-daemon', '--console=plain', '-PincludeNetworkTests=false', '-Pdistribution=legacy', 'assembleDebug']
    })
  }
  assert.throws(() => gradleCommand('assembleRelease'), /Only Debug/)
})

test('GitHub Debug and release commands pass only the selected target and fixed update URL', () => {
  assert.deepEqual(gradleCommand('assembleDebug', 'win32', 'github'), {
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', `gradlew.bat --no-daemon --console=plain -PincludeNetworkTests=false -Pdistribution=github -PupdateUrl=${githubUrl} assembleDebug`]
  })
  assert.deepEqual(gradleCommand('testDebugUnitTest', 'linux', 'github'), {
    command: 'sh',
    args: ['./gradlew', '--no-daemon', '--console=plain', '-PincludeNetworkTests=false', '-Pdistribution=github', `-PupdateUrl=${githubUrl}`, 'testDebugUnitTest']
  })
  assert.deepEqual(releaseGradleCommand('github', 'win32'), {
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', `gradlew.bat --no-daemon --console=plain -Pdistribution=github -PupdateUrl=${githubUrl} assembleRelease`]
  })
  assert.deepEqual(releaseGradleCommand('github', 'linux'), {
    command: 'sh', args: ['./gradlew', '--no-daemon', '--console=plain', '-Pdistribution=github', `-PupdateUrl=${githubUrl}`, 'assembleRelease']
  })
  assert.deepEqual(releaseGradleCommand('legacy', 'linux'), {
    command: 'sh', args: ['./gradlew', '--no-daemon', '--console=plain', '-Pdistribution=legacy', 'assembleRelease']
  })
  for (const invalid of ['other', 'github & other', '', null, {}]) {
    assert.throws(() => gradleCommand('assembleDebug', 'win32', invalid), /Distribution/)
    assert.throws(() => releaseGradleCommand(invalid, 'win32'), /Distribution/)
  }
})

test('SDK candidates include environment, escaped local.properties and the Windows default', () => {
  assert.deepEqual(androidSdkCandidates({
    ANDROID_SDK_ROOT: '/sdk/root', ANDROID_HOME: '/sdk/home', LOCALAPPDATA: '/local'
  }, 'other=value\nsdk.dir=C\\:\\\\Android\\ SDK\n'), [
    '/sdk/root', '/sdk/home', 'C:\\Android SDK', join('/local', 'Android/Sdk')
  ])
  assert.deepEqual(androidSdkCandidates({}), [])
})

test('all steps are ordered so fresh Web assets precede Debug tests, APK assembly and inspect', () => {
  const labels = [
    'Android SDK preflight',
    'Static types',
    'Default offline Vitest suite',
    'Quality-gate unit tests',
    'Desktop build',
    'Fresh Android Web assets',
    'Android Debug unit tests (network tests disabled)',
    'Android Debug APK',
    'Debug APK inspect (verify-release.mjs)'
  ]
  assert.deepEqual(verificationSteps({ env }).map(({ label }) => label), labels)
  assert.deepEqual(verificationSteps({ env, distribution: 'github' }).map(({ label }) => label), labels)
  assert.deepEqual(verificationSteps({ env, desktopOnly: true }).map(({ label }) => label), [
    'Static types', 'Default offline Vitest suite', 'Quality-gate unit tests', 'Desktop build'
  ])
  assert.throws(() => verificationSteps({ env: {} }), /npm run verify/)
  assert.throws(() => verificationSteps({ env, distribution: 'other' }), /Distribution/)
})

test('child process errors, nonzero statuses and signal termination fail the gate', () => {
  assert.doesNotThrow(() => assertCommandSucceeded({ status: 0 }, 'step'))
  for (const result of [{ status: 2 }, { status: null }, { status: 0, signal: 'SIGTERM' }, { error: { code: 'ENOENT' } }]) {
    assert.throws(() => assertCommandSucceeded(result, 'sample step'), /sample step:/)
  }
})

test('Debug inspect requires the exact APK, readable matching version and verified Debug certificate', () => {
  const apk = '/artifacts/app-debug.apk'
  const good = inspection(apk)
  assert.doesNotThrow(() => assertDebugInspection(good, apk))
  const artifact = good.artifacts[0]
  for (const patch of [
    { path: '/artifacts/another.apk' }, { path: null }, { format: 'exe' },
    { versionMatches: false }, { version: { supported: false } },
    { signature: { supported: false } },
    { signature: { supported: true, status: 'failed', debugCertificate: true } },
    { signature: { supported: true, status: 'verified', debugCertificate: false } }
  ]) {
    assert.throws(() => assertDebugInspection({ ...good, artifacts: [{ ...artifact, ...patch }] }, apk), /Debug APK inspect/)
  }
  for (const report of [null, {}, { mode: 'inspect' }, { mode: 'inspect', artifacts: [] }, { ...good, mode: 'signed' }, { ...good, artifacts: [artifact, artifact] }]) {
    assert.throws(() => assertDebugInspection(report, apk), /Debug APK inspect/)
  }
})

test('Debug inspect rejects the other distribution, missing package and absent or false Debug marker', () => {
  const apk = '/artifacts/app-debug.apk'
  for (const distribution of ['legacy', 'github']) {
    const good = inspection(apk, distribution)
    const artifact = good.artifacts[0]
    assert.doesNotThrow(() => assertDebugInspection(good, apk, distribution))
    assert.throws(() => assertDebugInspection(good, apk, distribution === 'legacy' ? 'github' : 'legacy'), /Debug APK inspect/)
    for (const patch of [
      { applicationId: undefined }, { applicationId: 'io.example.other' },
      { debuggable: undefined }, { debuggable: false }, { debuggable: 'true' }
    ]) {
      assert.throws(() => assertDebugInspection({
        ...good, artifacts: [{ ...artifact, version: { ...artifact.version, ...patch } }]
      }, apk, distribution), /Debug APK inspect/)
    }
  }
})

test('release output metadata must match the selected applicationId and versions before copying', () => {
  for (const distribution of ['legacy', 'github']) {
    const metadata = outputMetadata(distribution)
    assert.deepEqual(assertReleaseMetadata(metadata, versions, distribution), metadata.elements[0])
    assert.throws(() => assertReleaseMetadata(metadata, versions, distribution === 'legacy' ? 'github' : 'legacy'), /output metadata/)
    for (const patch of [{ applicationId: undefined }, { applicationId: 'io.example.other' }]) {
      assert.throws(() => assertReleaseMetadata({ ...metadata, ...patch }, versions, distribution), /output metadata/)
    }
    for (const patch of [
      { versionName: '0.6.4' }, { versionCode: 16 }, { versionCode: '17' },
      { outputFile: '../app-release.apk' }, { outputFile: 'sub\\app-release.apk' },
      { outputFile: '/app-release.apk' }, { outputFile: 'app-release.exe' }, { outputFile: null }
    ]) {
      assert.throws(() => assertReleaseMetadata({
        ...metadata, elements: [{ ...metadata.elements[0], ...patch }]
      }, versions, distribution), /output metadata/)
    }
  }
  for (const metadata of [null, {}, { elements: [] }, { elements: [{}, {}] }]) {
    assert.throws(() => assertReleaseMetadata(metadata, versions), /exactly one/)
  }
})

test('formal release inspect independently requires the actual APK target, Release marker and non-debug signer', () => {
  const apk = '/artifacts/app-release.apk'
  for (const distribution of ['legacy', 'github']) {
    const good = inspection(apk, distribution, false)
    const artifact = good.artifacts[0]
    assert.doesNotThrow(() => assertReleaseInspection(good, apk, distribution))
    assert.throws(() => assertReleaseInspection(good, apk, distribution === 'legacy' ? 'github' : 'legacy'), /release inspection/)
    for (const patch of [
      { path: '/artifacts/another.apk' }, { path: null }, { format: 'exe' }, { versionMatches: false },
      { version: { ...artifact.version, applicationId: undefined } },
      { version: { ...artifact.version, debuggable: true } },
      { version: { ...artifact.version, debuggable: undefined } },
      { signature: { ...artifact.signature, debugCertificate: true } },
      { signature: { ...artifact.signature, certificates: [] } },
      { signature: { ...artifact.signature, status: 'failed' } }
    ]) {
      assert.throws(() => assertReleaseInspection({ ...good, artifacts: [{ ...artifact, ...patch }] }, apk, distribution), /release inspection/)
    }
    for (const report of [null, {}, { ...good, mode: 'inspect' }, { ...good, passed: false }, { ...good, artifacts: [] }]) {
      assert.throws(() => assertReleaseInspection(report, apk, distribution), /release inspection/)
    }
  }
})

test('steps await completion and stop at the first failure with its label', async () => {
  const calls = []
  await runSteps([
    { label: 'first', action: async () => { calls.push('first start'); await Promise.resolve(); calls.push('first done') } },
    { label: 'second', action: () => { calls.push('second') } }
  ])
  assert.deepEqual(calls, ['first start', 'first done', 'second'])
  await assert.rejects(runSteps([
    { label: 'missing artifact', action: () => { throw new Error('required APK missing') } },
    { label: 'must not run', action: () => assert.fail('gate continued after a failure') }
  ]), /missing artifact: required APK missing/)
})
