import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { prepareGithubSource, publicSourcePath } from './prepare-github-source.mjs'

const rootFiles = [
  'package.json', 'package-lock.json', 'README.md', 'LICENSE', '.gitignore', 'electron-builder.yml',
  'electron.vite.config.mts', 'vite.android.config.mts', 'tsconfig.json', 'vitest.config.mts',
  'tailwind.config.js', 'postcss.config.js', 'android/build.gradle.kts', 'android/settings.gradle.kts',
  'android/app/build.gradle.kts', 'android/gradlew', 'android/gradlew.bat',
  'android/gradle/wrapper/gradle-wrapper.properties', 'android/gradle/wrapper/gradle-wrapper.jar',
  'android/app/src/main/AndroidManifest.xml'
]

async function file(root, path, contents) {
  const target = join(root, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, contents)
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'libretv-public-source-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'source')
  for (const path of rootFiles) await file(source, path, path === 'package.json' ? '{"version":"0.6.5"}' : 'public fixture\n')
  await file(source, 'src/example.ts', 'export const example = 1\n')
  await file(source, 'scripts/example.mjs', 'export const example = 1\n')
  return { directory, source, output: join(directory, 'prepared') }
}

function manifest() {
  return {
    schemaVersion: 1, version: '0.6.5', publishedAt: '2026-12-07T00:00:00.000Z', notes: '测试更新',
    artifacts: [{ platform: 'windows', arch: 'x64', kind: 'installer', size: 2, sha256: 'a'.repeat(64), url: 'https://github.com/weitestwei/libretv/releases/download/v0.6.5/LibreTV-Setup-0.6.5-UNSIGNED-MANUAL.exe' }]
  }
}

async function site(root, update = manifest()) {
  await file(root, 'latest.json', JSON.stringify(update))
  await file(root, 'index.html', '<!doctype html><title>Offline fixture</title>')
  await file(root, 'SHA256SUMS', 'fixture checksums\n')
  await file(root, 'do-not-copy.exe', 'synthetic binary fixture')
}

test('source snapshot excludes private configuration, binaries and generated assets', async (t) => {
  const { source, output } = await fixture(t)
  for (const path of ['android/gradle.properties', 'android/local.properties', 'scripts/.env.local', 'scripts/signing.properties', 'scripts/credentials.json', 'src/synthetic.pfx', 'android/app/src/main/assets/web/index.html']) {
    await file(source, path, 'SYNTHETIC-EXCLUDED-FIXTURE\n')
  }
  await file(source, 'release/private.json', 'SYNTHETIC-EXCLUDED-FIXTURE\n')
  const report = await prepareGithubSource({ output }, { sourceRoot: source })
  assert.equal(report.publishing, 'disabled')
  assert.equal(report.siteIncluded, false)
  assert.equal(report.version, '0.6.5')
  assert.equal(await readFile(join(output, 'src/example.ts'), 'utf8'), 'export const example = 1\n')
  const properties = await readFile(join(output, 'android/gradle.properties'), 'utf8')
  assert.match(properties, /android.useAndroidX=true/)
  assert.doesNotMatch(properties, /SYNTHETIC-EXCLUDED/)
  for (const entry of report.files) {
    assert.equal(entry.sha256.length, 64)
    assert.doesNotMatch(await readFile(join(output, entry.path), 'utf8'), /SYNTHETIC-EXCLUDED/)
  }
  assert.equal(report.files.some((entry) => entry.path.startsWith('release/')), false)
  assert.equal(report.files.some((entry) => entry.path.endsWith('.pfx')), false)
})

test('existing output remains untouched', async (t) => {
  const { source, output } = await fixture(t)
  await mkdir(output)
  await file(output, 'keep.txt', 'keep this directory')
  await assert.rejects(prepareGithubSource({ output }, { sourceRoot: source }), /EEXIST/)
  assert.equal(await readFile(join(output, 'keep.txt'), 'utf8'), 'keep this directory')
})

test('source root and exported trees cannot be used as output', async (t) => {
  const { source } = await fixture(t)
  for (const output of [source, join(source, 'src', 'export')]) {
    await assert.rejects(prepareGithubSource({ output }, { sourceRoot: source }), /Output cannot/)
  }
})

test('Windows case aliases cannot place output inside an exported tree', async (t) => {
  if (process.platform !== 'win32') { t.skip('Windows case-insensitive paths only'); return }
  const { source } = await fixture(t)
  const output = join(source, 'SRC', 'exported')
  await assert.rejects(prepareGithubSource({ output }, { sourceRoot: source }), /Output cannot/)
  await assert.rejects(stat(output), /ENOENT/)
})

test('output parent directory links cannot alias an exported tree', async (t) => {
  const { directory, source } = await fixture(t)
  const alias = join(directory, 'source-alias')
  try { await symlink(join(source, 'src'), alias, 'junction') } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('Host cannot create directory links'); return }
    throw error
  }
  const output = join(alias, 'exported')
  await assert.rejects(prepareGithubSource({ output }, { sourceRoot: source }), /Output cannot/)
  await assert.rejects(stat(output), /ENOENT/)
})

test('prepared Pages files are copied without release binaries', async (t) => {
  const { directory, source, output } = await fixture(t)
  const siteDirectory = join(directory, 'site')
  await site(siteDirectory)
  const report = await prepareGithubSource({ output, siteDirectory }, { sourceRoot: source })
  assert.equal(report.siteIncluded, true)
  assert.deepEqual(JSON.parse(await readFile(join(output, 'docs/latest.json'), 'utf8')), manifest())
  assert.equal(await readFile(join(output, 'docs/.nojekyll'), 'utf8'), '\n')
  await assert.rejects(stat(join(output, 'docs/do-not-copy.exe')), /ENOENT/)
})

test('foreign release links or a different site version leave no owned output', async (t) => {
  const { directory, source, output } = await fixture(t)
  const siteDirectory = join(directory, 'site')
  const update = manifest()
  update.artifacts[0].url = 'https://github.com/other/repo/releases/download/v0.6.5/setup.exe'
  await site(siteDirectory, update)
  await assert.rejects(prepareGithubSource({ output, siteDirectory }, { sourceRoot: source }), /selected GitHub release/)
  await assert.rejects(stat(output), /ENOENT/)
})

test('source directory symlinks are rejected without following them', async (t) => {
  const { source, output } = await fixture(t)
  await rename(join(source, 'src'), join(source, 'actual-src'))
  try { await symlink(join(source, 'actual-src'), join(source, 'src'), 'junction') } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { t.skip('Host cannot create directory links'); return }
    throw error
  }
  await assert.rejects(prepareGithubSource({ output }, { sourceRoot: source }), /symlinks/)
  await assert.rejects(stat(output), /ENOENT/)
})

test('public path selection rejects traversal and private file extensions', () => {
  for (const path of ['src/../private.json', '/src/public.ts', 'C:/src/public.ts', 'scripts/.env', 'scripts/.ssh/config.json', 'scripts/key.PFX', 'scripts/keystore.properties', 'android/gradle.properties', 'release/install.exe']) {
    assert.equal(publicSourcePath(path), false, path)
  }
  for (const path of ['src/renderer/src/App.tsx', 'scripts/release-targets.mjs', 'android/app/src/main/java/example/Main.kt']) {
    assert.equal(publicSourcePath(path), true, path)
  }
})
