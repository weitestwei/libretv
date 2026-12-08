import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { baseHttpsUrl, downloadPage, githubReleaseBaseUrl, parseArgs, prepareUpdate, validateManualReport, validateSignedReport } from './prepare-update.mjs'

const WINDOWS_SIGNER = 'a'.repeat(64)
const ANDROID_SIGNER = 'b'.repeat(64)
const VERSIONS = { desktop: '0.6.5', android: { versionName: '0.6.5', versionCode: 17 } }
const digest = (value) => createHash('sha256').update(value).digest('hex')

async function fixture(t, { portable = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'libretv-publish-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const windows = join(directory, 'LibreTV-Setup-0.6.5.exe')
  const apk = join(directory, 'app-release.apk')
  const optionalPortable = join(directory, 'LibreTV-Portable-0.6.5.exe')
  const reportFile = join(directory, 'verified.json')
  const notesFile = join(directory, 'notes.txt')
  const output = join(directory, 'static-output')
  const exeBytes = Buffer.from('offline EXE fixture, not executable or signed')
  const apkBytes = Buffer.from('offline APK fixture, not executable or signed')
  const portableBytes = Buffer.from('offline portable fixture, not executable or signed')
  await writeFile(windows, exeBytes)
  await writeFile(apk, apkBytes)
  if (portable) await writeFile(optionalPortable, portableBytes)
  await writeFile(notesFile, '修复更新\n<script>alert("notes")</script> & 发布说明')
  const windowsEntry = (path, bytes) => ({
    path, bytes: bytes.length, sha256: digest(bytes), format: 'exe', expectedVersion: '0.6.5', versionMatches: true,
    signature: { supported: true, status: 'Valid', certificate: { sha256: WINDOWS_SIGNER } },
    version: { supported: true, productVersion: '0.6.5.0', fileVersion: '0.6.5.0' }
  })
  const report = {
    schemaVersion: 1, mode: 'signed', passed: true, inspectedAt: '2026-12-07T00:00:00.000Z',
    versions: structuredClone(VERSIONS), failures: [], artifacts: [
      windowsEntry(windows, exeBytes),
      ...(portable ? [windowsEntry(optionalPortable, portableBytes)] : []),
      {
        path: apk, bytes: apkBytes.length, sha256: digest(apkBytes), format: 'apk', expectedVersion: '0.6.5', versionMatches: true,
        signature: { supported: true, status: 'verified', debugCertificate: false, certificates: [{ subject: 'CN=Approved Release', sha256: ANDROID_SIGNER }] },
        version: { supported: true, versionName: '0.6.5', versionCode: 17, applicationId: 'com.libretv.mobile', debuggable: false }
      }
    ]
  }
  await writeFile(reportFile, JSON.stringify(report))
  const options = {
    report: reportFile, windowsInstaller: windows, androidApk: apk,
    ...(portable ? { windowsPortable: optionalPortable } : {}),
    windowsSignerSha256: WINDOWS_SIGNER, androidSignerSha256: ANDROID_SIGNER,
    baseUrl: 'https://updates.example.test/libretv/0.6.5/', output, notesFile
  }
  const calls = []
  const dependencies = {
    readVersions: () => structuredClone(VERSIONS), now: () => new Date('2026-12-07T01:02:03.000Z'),
    verifyArtifacts: async (files, policy) => { calls.push({ files, policy }); return structuredClone(report) }
  }
  const selected = [
    { source: windows, kind: 'installer', platform: 'windows' },
    ...(portable ? [{ source: optionalPortable, kind: 'portable', platform: 'windows' }] : []),
    { source: apk, kind: 'apk', platform: 'android' }
  ]
  return { directory, reportFile, report, notesFile, options, dependencies, calls, selected, output, windows, apk, exeBytes, apkBytes }
}

async function manualFixture(t, { portable = false, android = false } = {}) {
  const f = await fixture(t, { portable })
  const androidReport = structuredClone(f.report)
  androidReport.distribution = 'github'
  androidReport.artifacts = androidReport.artifacts.filter((item) => item.format === 'apk')
  androidReport.artifacts[0].version.applicationId = 'io.github.weitestwei.libretv'
  const manualReport = structuredClone(f.report)
  manualReport.mode = 'unsigned-manual'
  manualReport.distribution = 'github'
  manualReport.buildClassification = 'manual-unsigned-release'
  manualReport.artifacts = manualReport.artifacts.filter((item) => item.format === 'exe')
  for (const artifact of manualReport.artifacts) {
    artifact.signature = { supported: true, status: 'NotSigned', certificate: null, timestampPresent: false }
  }
  f.report = manualReport
  f.androidReport = androidReport
  await writeFile(f.reportFile, JSON.stringify(manualReport))
  f.options.windowsMode = 'unsigned-manual'
  f.options.distribution = 'github'
  f.options.baseUrl = 'https://github.com/weitestwei/libretv/releases/download/v0.6.5/'
  delete f.options.windowsSignerSha256
  if (android) {
    f.androidReportFile = join(f.directory, 'android-signed.json')
    await writeFile(f.androidReportFile, JSON.stringify(androidReport))
    f.options.report = [f.reportFile, f.androidReportFile]
  } else {
    delete f.options.androidApk
    delete f.options.androidSignerSha256
    f.selected = f.selected.filter((item) => item.platform === 'windows')
  }
  f.dependencies.verifyArtifacts = async (files, policy) => {
    f.calls.push({ files, policy })
    return structuredClone(policy.mode === 'unsigned-manual' ? f.report : f.androidReport)
  }
  return f
}

async function saveReport(f, patch) {
  const report = structuredClone(f.report)
  patch(report)
  await writeFile(f.reportFile, JSON.stringify(report))
}

async function absent(path) {
  await assert.rejects(readFile(path), (error) => error.code === 'ENOENT')
}

test('CLI requires explicit sources, base URL, new output and public signer identities', () => {
  assert.deepEqual(parseArgs(['--help']), { help: true })
  const args = [
    '--report', '/artifacts/report.json', '--windows-installer', '/artifacts/setup.exe',
    '--android-apk', '/artifacts/release.apk', '--windows-signer-sha256', WINDOWS_SIGNER,
    '--android-signer-sha256', ANDROID_SIGNER, '--base-url', 'https://updates.example.test/', '--output', '/static/new'
  ]
  assert.equal(parseArgs(args).windowsInstaller, '/artifacts/setup.exe')
  assert.equal(parseArgs(args).baseUrl, 'https://updates.example.test/')
  assert.deepEqual(parseArgs([...args, '--report', '/artifacts/android-report.json']).report, [
    '/artifacts/report.json', '/artifacts/android-report.json'
  ])
  for (const invalid of [[], args.slice(2), [...args, '--upload'], [...args, '--output', '/overwrite'], [...args, '--help'], ['--report'], ['--unknown', 'x']]) {
    assert.throws(() => parseArgs(invalid), /Usage:/)
  }
})

test('base-url is explicit HTTPS without credentials, fragments or queries, and preserves a directory prefix', () => {
  assert.equal(baseHttpsUrl('https://updates.example.test/prefix').href, 'https://updates.example.test/prefix/')
  for (const url of ['', undefined, 'http://updates.example.test/', 'file:///local/', 'https://user:pass@updates.example.test/', 'https://updates.example.test/#hash', 'https://updates.example.test/?token=x']) {
    assert.throws(() => baseHttpsUrl(url))
  }
})

test('prepares deployable installer + APK directory and hashes every copied byte without signing or uploading', async (t) => {
  const f = await fixture(t)
  const result = await prepareUpdate(f.options, f.dependencies)
  assert.equal(result.output, resolve(f.output))
  assert.deepEqual((await readdir(f.output)).sort(), ['SHA256SUMS', 'artifacts', 'index.html', 'latest.json'])
  const manifest = JSON.parse(await readFile(join(f.output, 'latest.json'), 'utf8'))
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.version, '0.6.5')
  assert.equal(manifest.publishedAt, '2026-12-07T01:02:03.000Z')
  assert.deepEqual(manifest.artifacts.map((item) => [item.platform, item.kind, item.arch, item.versionCode]), [
    ['windows', 'installer', 'x64', undefined], ['android', 'apk', 'universal', 17]
  ])
  for (const item of manifest.artifacts) {
    assert.ok(item.url.startsWith(f.options.baseUrl + 'artifacts/'))
    const copied = await readFile(join(f.output, 'artifacts', new URL(item.url).pathname.split('/').pop()))
    assert.equal(copied.length, item.size)
    assert.equal(digest(copied), item.sha256)
  }
  assert.deepEqual(f.calls, [{ files: [f.windows, f.apk], policy: { mode: 'signed', versions: VERSIONS, distribution: 'legacy' } }])
  const sums = await readFile(join(f.output, 'SHA256SUMS'), 'utf8')
  for (const line of sums.trim().split('\n')) {
    const [sha, path] = line.split('  ')
    assert.equal(digest(await readFile(join(f.output, path))), sha)
  }
  const index = await readFile(join(f.output, 'index.html'), 'utf8')
  assert.ok(index.includes('Windows x64 安装版'))
  assert.ok(index.includes('Android APK'))
  assert.ok(index.includes('&lt;script&gt;alert(&quot;notes&quot;)&lt;/script&gt; &amp;'))
  assert.ok(!index.includes('<script>'))
  assert.ok(index.includes('Content-Security-Policy'))
})

test('separate Windows and Android signed reports combine without requiring a new report command', async (t) => {
  const f = await fixture(t)
  const windowsReport = { ...f.report, buildClassification: 'formal-signed-release', artifacts: [f.report.artifacts[0]] }
  const androidReport = { ...f.report, artifacts: [f.report.artifacts[1]] }
  const androidFile = join(f.directory, 'android-verified.json')
  await writeFile(f.reportFile, JSON.stringify(windowsReport))
  await writeFile(androidFile, JSON.stringify(androidReport))
  const result = await prepareUpdate({ ...f.options, report: [f.reportFile, androidFile] }, f.dependencies)
  assert.deepEqual(result.manifest.artifacts.map((item) => item.kind), ['installer', 'apk'])
  assert.equal(f.calls.length, 1)
})

test('each repeated report must independently be signed, pass, match versions and cover unique selected files', async (t) => {
  const f = await fixture(t)
  const windowsReport = { ...f.report, artifacts: [f.report.artifacts[0]] }
  const androidReport = { ...f.report, artifacts: [f.report.artifacts[1]] }
  const androidFile = join(f.directory, 'android-verified.json')
  await writeFile(f.reportFile, JSON.stringify(windowsReport))
  for (const mutate of [
    (report) => { report.mode = 'inspect'; report.passed = null },
    (report) => { report.mode = 'unsigned' },
    (report) => { report.versions.android.versionCode = 15 },
    (report) => { report.artifacts.push(structuredClone(f.report.artifacts[0])) },
    (report) => { report.artifacts = [] }
  ]) {
    const report = structuredClone(androidReport)
    mutate(report)
    await writeFile(androidFile, JSON.stringify(report))
    await assert.rejects(prepareUpdate({ ...f.options, report: [f.reportFile, androidFile] }, f.dependencies))
  }
  await assert.rejects(prepareUpdate({ ...f.options, report: [f.reportFile, f.reportFile] }, f.dependencies), /distinct signed reports/)
  assert.equal(f.calls.length, 0)
  await absent(join(f.output, 'latest.json'))
})

test('optional portable is copied as a distinct kind; notes can be omitted', async (t) => {
  const f = await fixture(t, { portable: true })
  delete f.options.notesFile
  const { manifest } = await prepareUpdate(f.options, f.dependencies)
  assert.deepEqual(manifest.artifacts.map((item) => item.kind), ['installer', 'portable', 'apk'])
  assert.equal(manifest.notes, '')
  assert.equal((await readdir(join(f.output, 'artifacts'))).length, 3)
})

test('existing output is never overwritten or removed', async (t) => {
  const f = await fixture(t)
  await mkdir(f.output)
  await writeFile(join(f.output, 'owner.txt'), 'keep me')
  await assert.rejects(prepareUpdate(f.options, f.dependencies), (error) => error.code === 'EEXIST')
  assert.equal(await readFile(join(f.output, 'owner.txt'), 'utf8'), 'keep me')
  assert.deepEqual(await readdir(f.output), ['owner.txt'])
})

test('rejects inspect/null/unsigned reports even when individual fixture signatures look valid', async (t) => {
  const f = await fixture(t)
  for (const patch of [
    { mode: 'inspect', passed: null }, { mode: 'unsigned', passed: true }, { passed: null }, { passed: false },
    { mode: 'signed', passed: true, failures: ['signature failure'] }, { buildClassification: 'local-unsigned-test' }
  ]) {
    await saveReport(f, (report) => Object.assign(report, patch))
    await assert.rejects(prepareUpdate(f.options, f.dependencies), /passing --signed/)
  }
  assert.equal(f.calls.length, 0)
  await absent(join(f.output, 'latest.json'))
})

test('requires Windows Valid plus approved public signer and readable exact embedded version', async (t) => {
  const f = await fixture(t)
  for (const mutate of [
    (a) => { a.signature.status = 'NotSigned' },
    (a) => { a.signature.supported = false },
    (a) => { a.signature.certificate.sha256 = 'c'.repeat(64) },
    (a) => { a.signature.certificate = null },
    (a) => { a.version.productVersion = '0.6.6' },
    (a) => { a.version.productVersion = null },
    (a) => { a.version.supported = false },
    (a) => { a.versionMatches = false }
  ]) {
    await saveReport(f, (report) => mutate(report.artifacts[0]))
    await assert.rejects(prepareUpdate(f.options, f.dependencies))
  }
  assert.equal(f.calls.length, 0)
})

test('rejects Debug APKs, missing signer classification, unapproved signers, other apps and mismatched versionCode', async (t) => {
  const f = await fixture(t)
  for (const mutate of [
    (a) => { a.signature.debugCertificate = true },
    (a) => { a.version.debuggable = true },
    (a) => { delete a.version.debuggable },
    (a) => { delete a.signature.debugCertificate },
    (a) => { a.signature.certificates[0].subject = 'CN=Android Debug,O=Android,C=US' },
    (a) => { a.signature.certificates[0].sha256 = 'c'.repeat(64) },
    (a) => { a.signature.certificates = [] },
    (a) => { a.signature.certificates.push({ subject: 'CN=Other', sha256: ANDROID_SIGNER }) },
    (a) => { a.signature.status = 'failed' },
    (a) => { a.version.applicationId = 'com.other.app' },
    (a) => { a.version.versionCode = 15 },
    (a) => { a.version.versionName = '0.6.3' }
  ]) {
    await saveReport(f, (report) => mutate(report.artifacts[1]))
    await assert.rejects(prepareUpdate(f.options, f.dependencies))
  }
  assert.equal(f.calls.length, 0)
})

test('rejects bad report paths, duplicate artifacts, unsafe size and hash metadata', async (t) => {
  const f = await fixture(t)
  for (const mutate of [
    (r) => { r.artifacts[0].path = join(f.directory, 'other.exe') },
    (r) => { r.artifacts.push(structuredClone(r.artifacts[0])) },
    (r) => { r.artifacts[0].bytes = 2 * 1024 * 1024 * 1024 + 1 },
    (r) => { r.artifacts[0].bytes = 0 },
    (r) => { r.artifacts[0].sha256 = 'not-a-hash' },
    (r) => { r.artifacts[0].format = 'apk' },
    (r) => { r.versions.android.versionName = '0.6.3' }
  ]) {
    await saveReport(f, mutate)
    await assert.rejects(prepareUpdate(f.options, f.dependencies))
  }
  assert.equal(f.calls.length, 0)
})

test('cannot invent or authorize a signer without an explicit public fingerprint', async (t) => {
  const f = await fixture(t)
  for (const field of ['windowsSignerSha256', 'androidSignerSha256']) {
    await assert.rejects(prepareUpdate({ ...f.options, [field]: undefined }, f.dependencies), /explicit SHA-256/)
    await assert.rejects(prepareUpdate({ ...f.options, [field]: '/keys/private.pfx' }, f.dependencies), /explicit SHA-256/)
  }
})

test('fresh verification is mandatory and uses signed policy, not the supplied report alone', async (t) => {
  const f = await fixture(t)
  const fresh = structuredClone(f.report)
  fresh.mode = 'inspect'
  fresh.passed = null
  await assert.rejects(prepareUpdate(f.options, {
    ...f.dependencies,
    verifyArtifacts: async (files, policy) => {
      assert.deepEqual(files, [f.windows, f.apk])
      assert.equal(policy.mode, 'signed')
      return fresh
    }
  }), /passing --signed/)
  await absent(join(f.output, 'latest.json'))
})

test('actual artifacts must still match supplied signed hashes, and failures leave no output', async (t) => {
  const f = await fixture(t)
  const fresh = structuredClone(f.report)
  fresh.artifacts[0].sha256 = 'c'.repeat(64)
  await assert.rejects(prepareUpdate(f.options, {
    ...f.dependencies, verifyArtifacts: async () => fresh
  }), /differs from the supplied/)
  await absent(join(f.output, 'latest.json'))
})

test('copying recomputes SHA-256 and byte counts to catch mutation after the fresh verifier', async (t) => {
  const f = await fixture(t)
  await assert.rejects(prepareUpdate(f.options, {
    ...f.dependencies,
    verifyArtifacts: async () => {
      await writeFile(f.windows, Buffer.alloc(f.exeBytes.length, 0))
      return structuredClone(f.report)
    }
  }), /copied SHA-256\/size/)
  await assert.rejects(readdir(f.output), (error) => error.code === 'ENOENT')
})

test('a size increase while copying fails and removes the entire newly owned directory', async (t) => {
  const f = await fixture(t)
  await assert.rejects(prepareUpdate(f.options, {
    ...f.dependencies,
    verifyArtifacts: async () => {
      await writeFile(f.apk, Buffer.concat([f.apkBytes, Buffer.from('extra')]))
      return structuredClone(f.report)
    }
  }), /size limit/)
  await assert.rejects(readdir(f.output), (error) => error.code === 'ENOENT')
})

test('checkout desktop/Android version divergence fails before verification', async (t) => {
  const f = await fixture(t)
  await assert.rejects(prepareUpdate(f.options, {
    ...f.dependencies, readVersions: () => ({ desktop: '0.6.5', android: { versionName: '0.6.6', versionCode: 17 } })
  }), /must be identical/)
  assert.equal(f.calls.length, 0)
})

test('notes and report input are bounded, and malformed UTF-8 / JSON do not produce output', async (t) => {
  const f = await fixture(t)
  await writeFile(f.notesFile, 'n'.repeat(20_001))
  await assert.rejects(prepareUpdate(f.options, f.dependencies), /20000/)
  await writeFile(f.notesFile, Buffer.from([0xff]))
  await assert.rejects(prepareUpdate(f.options, f.dependencies))
  delete f.options.notesFile
  await writeFile(f.reportFile, 'not JSON')
  await assert.rejects(prepareUpdate(f.options, f.dependencies))
  await writeFile(f.reportFile, Buffer.alloc(4 * 1024 * 1024 + 1))
  await assert.rejects(prepareUpdate(f.options, f.dependencies), /size limit/)
  await absent(join(f.output, 'latest.json'))
})

test('explicit Debug/unsigned filenames and duplicate selected source are rejected', async (t) => {
  const f = await fixture(t)
  const debug = join(f.directory, 'app-debug.apk')
  await writeFile(debug, f.apkBytes)
  await assert.rejects(prepareUpdate({ ...f.options, androidApk: debug }, f.dependencies), /Debug, unsigned and test/)
  await assert.rejects(prepareUpdate({ ...f.options, windowsPortable: f.windows }, f.dependencies), /distinct source/)
})

test('symlink artifacts are rejected before verification when the host supports creating them', async (t) => {
  const f = await fixture(t)
  const link = join(f.directory, 'linked-release.apk')
  try { await symlink(f.apk, link) } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('Host requires a privilege to create symbolic links'); return }
    throw error
  }
  await assert.rejects(prepareUpdate({ ...f.options, androidApk: link }, f.dependencies), /no symbolic links/)
  assert.equal(f.calls.length, 0)
})

test('the download page escapes both URL attributes and release text', () => {
  const page = downloadPage({
    version: '<bad>', publishedAt: '<date>', notes: '<img src=x onerror=alert(1)>',
    artifacts: [{ platform: 'windows', kind: 'installer', size: 1, sha256: 'a'.repeat(64), url: 'https://updates.example.test/" onmouseover="x' }]
  })
  assert.ok(page.includes('&lt;bad&gt;'))
  assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(page.includes('&quot; onmouseover=&quot;x'))
  assert.ok(!page.includes('<img'))
})

test('report policy accepts only exact approved fingerprints, with case normalized', async (t) => {
  const f = await fixture(t)
  const validated = validateSignedReport(f.report, f.selected, VERSIONS, {
    windows: WINDOWS_SIGNER.toUpperCase(), android: ANDROID_SIGNER.toUpperCase()
  })
  assert.equal(validated.length, 2)
  assert.equal(validated[0].sha256, digest(f.exeBytes))
})

test('manual CLI requires explicit mode and GitHub target; Android and its fingerprint are optional together', () => {
  const args = ['--windows-mode', 'unsigned-manual', '--distribution=github', '--report', '/fixture/manual.json',
    '--windows-installer', '/fixture/setup.exe', '--base-url', 'https://github.com/weitestwei/libretv/releases/download/v0.6.5/', '--output', '/fixture/staging']
  const parsed = parseArgs(args)
  assert.equal(parsed.windowsMode, 'unsigned-manual')
  assert.equal(parsed.distribution, 'github')
  assert.equal(parsed.androidApk, undefined)
  for (const invalid of [args.filter((arg) => arg !== '--distribution=github'),
    [...args, '--windows-mode', 'signed'], [...args, '--distribution', 'legacy'],
    [...args, '--android-apk', '/fixture/release.apk'],
    args.map((arg) => arg === 'unsigned-manual' ? 'unsigned-test' : arg)]) {
    assert.throws(() => parseArgs(invalid))
  }
  assert.equal(parseArgs([...args, '--android-apk', '/fixture/release.apk', '--android-signer-sha256', ANDROID_SIGNER]).androidSignerSha256, ANDROID_SIGNER)
})

test('manual base URL is the exact flat HTTPS GitHub Releases attachment root for this version', () => {
  const base = 'https://github.com/weitestwei/libretv/releases/download/v0.6.5/'
  assert.equal(githubReleaseBaseUrl(base, '0.6.5').href, base)
  assert.equal(githubReleaseBaseUrl(base.slice(0, -1), '0.6.5').href, base)
  for (const invalid of [base.replace('https:', 'http:'), base.replace('github.com', 'github.com.evil.test'),
    base.replace('weitestwei/libretv', 'other/libretv'), base.replace('v0.6.5', 'v0.6.4'), `${base}artifacts/`,
    `${base}?token=x`, `${base}#x`, base.replace('github.com', 'user:pass@github.com'),
    'https://weitestwei.github.io/libretv/']) {
    assert.throws(() => githubReleaseBaseUrl(invalid, '0.6.5'))
  }
})

test('manual Windows-only staging is flat, schema1, clearly labeled and has no fabricated Android link', async (t) => {
  const f = await manualFixture(t, { portable: true })
  const { manifest } = await prepareUpdate(f.options, f.dependencies)
  assert.deepEqual(Object.keys(manifest).sort(), ['artifacts', 'notes', 'publishedAt', 'schemaVersion', 'version'])
  assert.equal(manifest.schemaVersion, 1)
  assert.deepEqual(manifest.artifacts.map((item) => item.kind), ['installer', 'portable'])
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0], {
    files: f.selected.map((item) => item.source), policy: { mode: 'unsigned-manual', versions: VERSIONS, distribution: 'github' }
  })
  const expectedNames = manifest.artifacts.map((item) => new URL(item.url).pathname.split('/').pop())
  assert.deepEqual((await readdir(f.output)).sort(), ['SHA256SUMS', 'index.html', 'latest.json', ...expectedNames].sort())
  for (const artifact of manifest.artifacts) {
    assert.match(artifact.url, /^https:\/\/github\.com\/weitestwei\/libretv\/releases\/download\/v0\.6\.5\/[^/]+-UNSIGNED-MANUAL\.exe$/)
    assert.equal(digest(await readFile(join(f.output, new URL(artifact.url).pathname.split('/').pop()))), artifact.sha256)
    assert.deepEqual(Object.keys(artifact).sort(), ['arch', 'kind', 'platform', 'sha256', 'size', 'url'])
  }
  const sums = await readFile(join(f.output, 'SHA256SUMS'), 'utf8')
  for (const line of sums.trim().split('\n')) {
    const [sha, path] = line.split('  ')
    assert.ok(!path.includes('/'))
    assert.equal(digest(await readFile(join(f.output, path))), sha)
  }
  const page = await readFile(join(f.output, 'index.html'), 'utf8')
  assert.match(page, /Windows 未签名手动安装（UNSIGNED-MANUAL）/)
  assert.match(page, /不自动安装 Windows 更新/)
  assert.match(page, /Android 正式 APK 尚未准备/)
  assert.doesNotMatch(page, /href="[^"]*\.apk/)
})

test('optional manual Android APK keeps its approved signed report and gets a separate fresh signed inspection', async (t) => {
  const f = await manualFixture(t, { android: true })
  const { manifest } = await prepareUpdate(f.options, f.dependencies)
  assert.deepEqual(f.calls, [
    { files: [f.windows], policy: { mode: 'unsigned-manual', versions: VERSIONS, distribution: 'github' } },
    { files: [f.apk], policy: { mode: 'signed', versions: VERSIONS, distribution: 'github' } }
  ])
  assert.equal(manifest.artifacts[1].versionCode, 17)
  assert.match(manifest.artifacts[1].url, /\/v0\.6\.5\/LibreTV-0\.6\.5-android-universal\.apk$/)
  assert.equal(digest(await readFile(join(f.output, 'LibreTV-0.6.5-android-universal.apk'))), digest(f.apkBytes))
  const page = await readFile(join(f.output, 'index.html'), 'utf8')
  assert.match(page, /Android APK<\/a>/)
  assert.doesNotMatch(page, /Android 正式 APK 尚未准备/)
})

test('manual rejects inspect, old local unsigned, failed and wrongly classified or targeted reports before fresh checks', async (t) => {
  const f = await manualFixture(t)
  for (const patch of [
    { mode: 'inspect', passed: null }, { mode: 'unsigned', buildClassification: 'local-unsigned-test' },
    { mode: 'signed', buildClassification: 'formal-signed-release' }, { passed: false }, { passed: null },
    { failures: ['synthetic failure'] }, { buildClassification: 'local-unsigned-test' },
    { buildClassification: 'formal-signed-release' }, { buildClassification: undefined },
    { distribution: 'legacy' }, { distribution: undefined }
  ]) {
    await saveReport(f, (report) => Object.assign(report, patch))
    await assert.rejects(prepareUpdate(f.options, f.dependencies))
  }
  assert.equal(f.calls.length, 0)
  await absent(join(f.output, 'latest.json'))
})

test('manual supplied Windows signatures require exact NotSigned, explicit absent certificates and exact product/file versions', async (t) => {
  const f = await manualFixture(t)
  for (const mutate of [
    ...['Unknown', 'UnknownError', 'InvalidSignature', 'HashMismatch', 'failed', 'Valid', 'not-checked'].map((status) => (a) => { a.signature.status = status }),
    (a) => { a.signature.supported = false }, (a) => { a.signature.certificate = {} },
    (a) => { delete a.signature.certificate }, (a) => { a.signature.timestampPresent = true },
    (a) => { a.version.productVersion = '0.6.4' }, (a) => { a.version.fileVersion = '0.6.5.1' },
    (a) => { delete a.version.fileVersion }, (a) => { a.versionMatches = false }
  ]) {
    await saveReport(f, (report) => mutate(report.artifacts[0]))
    await assert.rejects(prepareUpdate(f.options, f.dependencies))
  }
  assert.equal(f.calls.length, 0)
  const invalid = structuredClone(f.report)
  invalid.artifacts.push({ ...invalid.artifacts[0], path: f.apk, format: 'apk' })
  assert.throws(() => validateManualReport(invalid, f.selected, VERSIONS), /EXE artifacts only/)
})

test('default signed mode still rejects a manual report even with explicit approved Windows fingerprint', async (t) => {
  const f = await fixture(t)
  await saveReport(f, (report) => {
    report.mode = 'unsigned-manual'
    report.buildClassification = 'manual-unsigned-release'
    report.distribution = 'github'
  })
  await assert.rejects(prepareUpdate(f.options, f.dependencies), /passing --signed/)
  assert.equal(f.calls.length, 0)
})

test('manual APK cannot use Debug flags, a wrong package, an unsigned report or a missing/unapproved public signer', async (t) => {
  const f = await manualFixture(t, { android: true })
  await assert.rejects(prepareUpdate({ ...f.options, androidSignerSha256: undefined }, f.dependencies), /explicit SHA-256/)
  for (const mutate of [
    (r) => { r.mode = 'inspect'; r.passed = null },
    (r) => { r.mode = 'unsigned-manual'; r.buildClassification = 'manual-unsigned-release' },
    (r) => { r.artifacts[0].version.debuggable = true },
    (r) => { delete r.artifacts[0].version.debuggable },
    (r) => { r.artifacts[0].signature.debugCertificate = true },
    (r) => { r.artifacts[0].signature.certificates[0].subject = 'CN=Android Debug,O=Android,C=US' },
    (r) => { r.artifacts[0].signature.certificates[0].sha256 = 'c'.repeat(64) },
    (r) => { r.artifacts[0].signature.status = 'failed' },
    (r) => { r.artifacts[0].version.applicationId = 'com.libretv.mobile' },
    (r) => { r.artifacts[0].version.applicationId = 'com.other.app' },
    (r) => { r.artifacts[0].version.versionCode = 16 },
    (r) => { r.artifacts[0].version.versionName = '0.6.4' }
  ]) {
    const report = structuredClone(f.androidReport)
    mutate(report)
    await writeFile(f.androidReportFile, JSON.stringify(report))
    await assert.rejects(prepareUpdate(f.options, f.dependencies))
  }
  assert.equal(f.calls.length, 0)
  await writeFile(f.androidReportFile, JSON.stringify(f.androidReport))
  await assert.rejects(prepareUpdate({ ...f.options, report: f.reportFile }, f.dependencies), /do not cover/)
  const debug = join(f.directory, 'app-debug.apk')
  await writeFile(debug, 'placeholder is never a release')
  await assert.rejects(prepareUpdate({ ...f.options, androidApk: debug }, f.dependencies), /Debug, unsigned and test/)
  await absent(join(f.output, 'latest.json'))
})

test('manual fresh verification independently rejects invalid signature status, wrong report class and changed hashes', async (t) => {
  const f = await manualFixture(t)
  for (const mutate of [
    (r) => { r.artifacts[0].signature.status = 'InvalidSignature' },
    (r) => { r.mode = 'unsigned'; r.buildClassification = 'local-unsigned-test' },
    (r) => { r.buildClassification = undefined },
    (r) => { r.distribution = 'legacy' },
    (r) => { r.artifacts[0].sha256 = 'c'.repeat(64) }
  ]) {
    const fresh = structuredClone(f.report)
    mutate(fresh)
    await assert.rejects(prepareUpdate(f.options, { ...f.dependencies, verifyArtifacts: async (_files, policy) => {
      assert.equal(policy.mode, 'unsigned-manual')
      assert.equal(policy.distribution, 'github')
      return fresh
    } }))
  }
  await absent(join(f.output, 'latest.json'))
})

test('manual fresh signed APK inspection rejects newly Debug or wrong-package artifacts', async (t) => {
  const f = await manualFixture(t, { android: true })
  for (const mutate of [(a) => { a.version.debuggable = true }, (a) => { a.version.applicationId = 'com.libretv.mobile' }]) {
    await assert.rejects(prepareUpdate(f.options, { ...f.dependencies, verifyArtifacts: async (_files, policy) => {
      if (policy.mode === 'unsigned-manual') return structuredClone(f.report)
      assert.equal(policy.mode, 'signed')
      assert.equal(policy.distribution, 'github')
      const report = structuredClone(f.androidReport)
      mutate(report.artifacts[0])
      return report
    } }), /APK must be non-Debug/)
  }
  await absent(join(f.output, 'latest.json'))
})

test('manual copy rehashes bytes, catches same-size mutation and growth, and removes only its new output', async (t) => {
  const f = await manualFixture(t)
  for (const bytes of [Buffer.alloc(f.exeBytes.length, 0), Buffer.concat([f.exeBytes, Buffer.from('extra')])]) {
    await writeFile(f.windows, f.exeBytes)
    await assert.rejects(prepareUpdate(f.options, { ...f.dependencies, verifyArtifacts: async () => {
      await writeFile(f.windows, bytes)
      return structuredClone(f.report)
    } }), /copied SHA-256\/size|size limit/)
    await assert.rejects(readdir(f.output), (error) => error.code === 'ENOENT')
  }
  await writeFile(f.windows, f.exeBytes)
  await mkdir(f.output)
  await writeFile(join(f.output, 'owner.txt'), 'keep manual output')
  await assert.rejects(prepareUpdate(f.options, f.dependencies), (error) => error.code === 'EEXIST')
  assert.deepEqual(await readdir(f.output), ['owner.txt'])
  assert.equal(await readFile(join(f.output, 'owner.txt'), 'utf8'), 'keep manual output')
})

test('only manual Windows files may carry the UNSIGNED-MANUAL label; local UNSIGNED-TEST stays rejected', async (t) => {
  const f = await manualFixture(t)
  const labeled = join(f.directory, 'LibreTV-Setup-0.6.5-UNSIGNED-MANUAL.exe')
  await writeFile(labeled, f.exeBytes)
  f.options.windowsInstaller = labeled
  f.report.artifacts[0].path = labeled
  await writeFile(f.reportFile, JSON.stringify(f.report))
  await prepareUpdate(f.options, f.dependencies)
  const unsignedTest = join(f.directory, 'LibreTV-Setup-0.6.5-UNSIGNED-TEST.exe')
  await writeFile(unsignedTest, f.exeBytes)
  await assert.rejects(prepareUpdate({ ...f.options, windowsInstaller: unsignedTest }, f.dependencies), /Debug, unsigned and test/)
})

test('signed GitHub distribution keeps static artifacts URLs and requires the new real APK application ID', async (t) => {
  const f = await fixture(t)
  f.options.distribution = 'github'
  f.report.distribution = 'github'
  f.report.artifacts[1].version.applicationId = 'io.github.weitestwei.libretv'
  await writeFile(f.reportFile, JSON.stringify(f.report))
  const { manifest } = await prepareUpdate(f.options, f.dependencies)
  assert.ok(manifest.artifacts.every((a) => a.url.startsWith(f.options.baseUrl + 'artifacts/')))
  assert.equal(f.calls[0].policy.distribution, 'github')
  const wrong = structuredClone(f.report)
  wrong.artifacts[1].version.applicationId = 'com.libretv.mobile'
  assert.throws(() => validateSignedReport(wrong, f.selected, VERSIONS, { windows: WINDOWS_SIGNER, android: ANDROID_SIGNER }, 'github'), /application ID/)
})
