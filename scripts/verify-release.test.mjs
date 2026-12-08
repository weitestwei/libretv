import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { exactWindowsVersion, parseAndroidBadging, verifyArtifacts } from './verify-release.mjs'

const VERSIONS = { desktop: '0.6.5', android: { versionName: '0.6.5', versionCode: 17 } }
const manualObservation = () => ({
  signature: { supported: true, status: 'NotSigned', certificate: null, timestampPresent: false },
  version: { supported: true, productVersion: '0.6.5.0', fileVersion: '0.6.5.0' }
})
const androidObservation = (applicationId = 'io.github.weitestwei.libretv') => ({
  signature: { supported: true, status: 'verified', debugCertificate: false, certificates: [{ subject: 'CN=Release', sha256: 'a'.repeat(64) }] },
  version: { supported: true, versionName: '0.6.5', versionCode: 17, applicationId, debuggable: false }
})

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'libretv-inspect-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const exe = join(directory, 'fixture.exe')
  const apk = join(directory, 'fixture.apk')
  await writeFile(exe, 'synthetic EXE bytes; never executed')
  await writeFile(apk, 'synthetic APK bytes; never executed')
  return { exe, apk }
}

function verify(file, observation, mode = 'unsigned-manual', distribution = 'github') {
  return verifyArtifacts([file], { mode, versions: VERSIONS, distribution }, {
    inspectWindows: () => structuredClone(observation), inspectAndroid: () => structuredClone(observation)
  })
}

test('manual verifier creates a distinct strict release classification with exact version resources', async (t) => {
  const { exe } = await fixture(t)
  const report = await verify(exe, manualObservation())
  assert.equal(report.mode, 'unsigned-manual')
  assert.equal(report.buildClassification, 'manual-unsigned-release')
  assert.equal(report.distribution, 'github')
  assert.equal(report.passed, true)
  assert.deepEqual(report.failures, [])
  assert.equal(report.artifacts[0].versionMatches, true)
  assert.equal(report.artifacts[0].signature.certificate, null)
  await assert.rejects(verify(exe, manualObservation(), 'unsigned-manual', 'legacy'), /github/)
  await assert.rejects(verify(exe, manualObservation(), 'unsigned-manual', 'other'), /Distribution/)
  await assert.rejects(verify(exe, manualObservation(), 'unknown'), /Unknown/)
})

test('manual policy never treats unknown, failed or invalid signatures as NotSigned', async (t) => {
  const { exe } = await fixture(t)
  for (const status of ['Unknown', 'UnknownError', 'InvalidSignature', 'HashMismatch', 'NotTrusted', 'failed', 'not-checked', 'Valid', 'verified', '', null]) {
    const observation = manualObservation()
    observation.signature.status = status
    assert.equal((await verify(exe, observation)).passed, false, `status ${status}`)
  }
  for (const mutate of [
    (o) => { o.signature.supported = false },
    (o) => { o.signature.certificate = { sha256: 'b'.repeat(64) } },
    (o) => { delete o.signature.certificate },
    (o) => { o.signature.timestampPresent = true },
    (o) => { delete o.signature.timestampPresent }
  ]) {
    const observation = manualObservation()
    mutate(observation)
    assert.equal((await verify(exe, observation)).passed, false)
  }
})

test('manual mode rejects missing, stale and merely prefix-matching EXE versions', async (t) => {
  const { exe } = await fixture(t)
  for (const field of ['productVersion', 'fileVersion']) {
    for (const value of [undefined, null, '', '0.6.4', '0.6.5.1', '0.6.5.0.0', ' 0.6.5', '45.4.1']) {
      const observation = manualObservation()
      observation.version[field] = value
      const report = await verify(exe, observation)
      assert.equal(report.passed, false)
      assert.equal(report.artifacts[0].versionMatches, false)
    }
  }
  assert.equal(exactWindowsVersion({ supported: false, productVersion: '0.6.5', fileVersion: '0.6.5' }, '0.6.5'), false)
  assert.equal(exactWindowsVersion({ supported: true, productVersion: '0.6.5', fileVersion: '0.6.5.0' }, '0.6.5'), true)
})

test('old unsigned-test observations cannot become manual releases and manual accepts EXEs only', async (t) => {
  const { exe, apk } = await fixture(t)
  const oldObservation = manualObservation()
  oldObservation.signature.status = 'failed'
  oldObservation.version.productVersion = '45.4.1'
  const old = await verify(exe, oldObservation, 'unsigned')
  assert.equal(old.passed, true)
  assert.equal(old.mode, 'unsigned')
  assert.equal(old.buildClassification, undefined)
  assert.equal((await verify(exe, oldObservation)).passed, false)
  const apkReport = await verify(apk, androidObservation())
  assert.equal(apkReport.passed, false)
  assert.ok(apkReport.failures.some((failure) => failure.includes('EXE artifacts only')))
})

test('aapt2 successful badging explicitly distinguishes Debug and non-Debug builds, including CRLF', () => {
  const badging = "package: name='io.github.weitestwei.libretv' versionCode='17' versionName='0.6.5' platformBuildVersionName='16'\r\napplication-label:'LibreTV'\r\n"
  const release = parseAndroidBadging({ status: 0, stdout: badging })
  assert.deepEqual(release, { supported: true, applicationId: 'io.github.weitestwei.libretv', versionName: '0.6.5', versionCode: 17, debuggable: false })
  assert.equal(parseAndroidBadging({ status: 0, stdout: `${badging}application-debuggable\r\n` }).debuggable, true)
  for (const result of [{ status: 1, stdout: badging }, { error: new Error('synthetic'), status: 0, stdout: badging }, { status: 0, stdout: 'not badging' }]) {
    const failed = parseAndroidBadging(result)
    assert.equal(failed.supported, false)
    assert.equal(failed.debuggable, undefined)
  }
})

test('signed APK verification enforces distribution ID, exact code and a non-Debug build beyond certificate DN', async (t) => {
  const { apk } = await fixture(t)
  assert.equal((await verify(apk, androidObservation(), 'signed')).passed, true)
  for (const mutate of [
    (o) => { o.version.debuggable = true },
    (o) => { delete o.version.debuggable },
    (o) => { o.signature.debugCertificate = true },
    (o) => { o.signature.status = 'Valid' },
    (o) => { o.signature.certificates = [] },
    (o) => { o.version.applicationId = 'com.libretv.mobile' },
    (o) => { o.version.applicationId = 'com.other.app' },
    (o) => { o.version.versionCode = 16 },
    (o) => { o.version.versionName = '0.6.4' }
  ]) {
    const observation = androidObservation()
    mutate(observation)
    assert.equal((await verify(apk, observation, 'signed')).passed, false)
  }
  assert.equal((await verify(apk, androidObservation('com.libretv.mobile'), 'signed', 'legacy')).passed, true)
  assert.equal((await verify(apk, androidObservation(), 'signed', 'legacy')).passed, false)
})

test('Debug inspect remains usable and records actual debuggable state and target ID mismatches', async (t) => {
  const { apk } = await fixture(t)
  const debug = androidObservation('com.libretv.mobile')
  debug.version.debuggable = true
  debug.signature.debugCertificate = true
  const report = await verify(apk, debug, 'inspect', 'legacy')
  assert.equal(report.passed, null)
  assert.equal(report.artifacts[0].version.debuggable, true)
  assert.equal(report.artifacts[0].applicationIdMatches, true)
  assert.deepEqual(report.failures, [])
  const wrongTarget = await verify(apk, debug, 'inspect', 'github')
  assert.equal(wrongTarget.artifacts[0].applicationIdMatches, false)
  assert.ok(wrongTarget.failures.some((failure) => failure.includes('application ID')))
})
