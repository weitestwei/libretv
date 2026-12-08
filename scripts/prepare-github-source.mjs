#!/usr/bin/env node
/** Create a reviewable source/site snapshot. Never runs git, signs, uploads or publishes. */
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseUpdateManifest } from '../src/shared/updates.ts'
import { GITHUB_REPOSITORY } from './release-targets.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MAX_FILE = 32 * 1024 * 1024
const MAX_TOTAL = 128 * 1024 * 1024
const files = [
  'package.json', 'package-lock.json', 'README.md', 'QUALITY_CHECKS.md', 'LICENSE', '.gitignore',
  'electron-builder.yml', 'electron.vite.config.mts', 'vite.android.config.mts', 'tsconfig.json',
  'vitest.config.mts', 'vitest.integration.config.mts', 'tailwind.config.js', 'postcss.config.js',
  'android/build.gradle.kts', 'android/settings.gradle.kts', 'android/app/build.gradle.kts',
  'android/gradlew', 'android/gradlew.bat', 'android/gradle/wrapper/gradle-wrapper.properties',
  'android/gradle/wrapper/gradle-wrapper.jar', 'android/app/src/main/AndroidManifest.xml'
]
const trees = ['src', 'scripts', 'build', 'android/app/src/main/java', 'android/app/src/main/res', 'android/app/src/main/assets', 'android/app/src/test']
const extensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.json', '.css', '.html', '.xml', '.kt', '.kts', '.java', '.md', '.txt', '.properties', '.pro', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.icns', '.bmp', '.woff', '.woff2', '.ttf', '.otf', '.map'])
const publicGradleProperties = 'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\nandroid.useAndroidX=true\nkotlin.code.style=official\n'

export function publicSourcePath(path) {
  const normalized = path.replaceAll('\\', '/')
  if (/^(?:\/|[a-zA-Z]:)/.test(normalized) || normalized.split('/').some((part) => part === '..' || part === '.')) return false
  if (/(^|\/)(?:\.env[^/]*|\.git|\.gradle|\.ssh|node_modules|keystore|local\.properties|gradle\.properties|keystore\.properties|signing\.properties|credentials\.json|secrets\.json)(?:\/|$)/i.test(normalized)) return false
  if (/\.(?:jks|keystore|p12|pfx|pem|key|apk|aab|exe|zip|log)$/i.test(normalized)) return false
  if (normalized.startsWith('android/app/src/main/assets/web/')) return false
  return files.includes(normalized) || (trees.some((tree) => normalized.startsWith(`${tree}/`)) && extensions.has(extname(normalized).toLowerCase()))
}

async function optionalStat(path) {
  try { return await lstat(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

export async function prepareGithubSource(options, dependencies = {}) {
  const source = resolve(dependencies.sourceRoot ?? root)
  if (!options.output) throw new Error('An explicit new output directory is required.')
  const output = resolve(options.output)
  const canonicalSource = await realpath(source)
  const canonicalOutput = resolve(await realpath(dirname(output)), basename(output))
  const relativeOutput = relative(canonicalSource, canonicalOutput).replaceAll('\\', '/')
  const within = process.platform === 'win32' ? relativeOutput.toLowerCase() : relativeOutput
  if (!within || trees.some((tree) => within === tree || within.startsWith(`${tree}/`))) {
    throw new Error('Output cannot be the source root or inside an exported source tree.')
  }
  const pkg = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(pkg.version ?? '')) throw new Error('A stable source version is required.')
  const entries = []
  let total = 0
  let created = false
  const save = async (path, data, generated = false) => {
    if (data.length === 0 || data.length > MAX_FILE || data.length > MAX_TOTAL - total) throw new Error('Source snapshot exceeds its byte limits or contains an empty required file.')
    const target = join(output, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data, { flag: 'wx' })
    total += data.length
    entries.push({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), ...(generated ? { generated: true } : {}) })
  }
  const copy = async (path) => {
    const input = join(source, path)
    const stats = await lstat(input)
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_FILE) throw new Error(`Source must be a bounded regular file: ${path}`)
    const data = await readFile(input)
    if (data.length !== stats.size) throw new Error(`Source changed while copying: ${path}`)
    await save(path, data)
  }
  const walk = async (path) => {
    const stats = await optionalStat(join(source, path))
    if (!stats) return
    if (stats.isSymbolicLink()) throw new Error(`Source symlinks are not exported: ${path}`)
    if (!stats.isDirectory()) throw new Error(`Source tree is not a directory: ${path}`)
    for (const entry of await readdir(join(source, path), { withFileTypes: true })) {
      const name = `${path}/${entry.name}`
      if (entry.isDirectory()) {
        if (/(^|\/)(?:\.git|\.gradle|node_modules|keystore)(?:\/|$)/i.test(name) || name === 'android/app/src/main/assets/web') continue
        await walk(name)
      } else if (publicSourcePath(name)) await copy(name)
    }
  }
  try {
    await mkdir(output)
    created = true
    for (const path of files) {
      const stats = await optionalStat(join(source, path))
      if (!stats && ['QUALITY_CHECKS.md', 'vitest.integration.config.mts'].includes(path)) continue
      if (!stats) throw new Error(`Required public source file is missing: ${path}`)
      await copy(path)
    }
    for (const path of trees) await walk(path)
    // Do not open local Gradle properties: they can carry signing credentials.
    await save('android/gradle.properties', Buffer.from(publicGradleProperties), true)
    if (options.siteDirectory) {
      const site = resolve(options.siteDirectory)
      const siteStats = await lstat(site)
      if (!siteStats.isDirectory() || siteStats.isSymbolicLink()) throw new Error('Site must be a regular prepared directory.')
      const staticNames = ['latest.json', 'index.html', 'SHA256SUMS']
      const data = new Map()
      for (const name of staticNames) {
        const stats = await lstat(join(site, name))
        if (!stats.isFile() || stats.isSymbolicLink() || stats.size < 1 || stats.size > 1024 * 1024) throw new Error('Site inputs must be bounded regular static files.')
        data.set(name, await readFile(join(site, name)))
      }
      const manifest = parseUpdateManifest(JSON.parse(data.get('latest.json').toString('utf8')))
      const assetRoot = `https://github.com/${GITHUB_REPOSITORY}/releases/download/v${pkg.version}/`
      if (manifest.version !== pkg.version || manifest.artifacts.some((artifact) => !artifact.url.startsWith(assetRoot) || /[/?#]/.test(artifact.url.slice(assetRoot.length)))) {
        throw new Error('Prepared site must match this source version and use flat assets in the selected GitHub release.')
      }
      for (const name of staticNames) await save(`docs/${name}`, data.get(name))
      await save('docs/.nojekyll', Buffer.from('\n'), true)
    }
    entries.sort((left, right) => left.path.localeCompare(right.path))
    const report = {
      schemaVersion: 1, repository: GITHUB_REPOSITORY, version: pkg.version,
      publishing: 'disabled', siteIncluded: Boolean(options.siteDirectory),
      files: entries, totalBytes: total,
      excluded: ['signing keys and local properties', 'local environment files', 'dependencies and build outputs', 'generated Android Web assets', 'release binaries and local data'],
      generatedConfiguration: ['android/gradle.properties contains public defaults only; the local file was not read']
    }
    await writeFile(join(output, 'upload-manifest.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
    return report
  } catch (error) {
    if (created) await rm(output, { recursive: true, force: true })
    throw error
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/prepare-github-source.mjs --output <new-directory> [--site <prepared-update-directory>]')
    console.log('Creates public source/site files and upload-manifest.json for review. Never opens signing keys or local Gradle properties, runs git, uploads, or publishes.')
    return
  }
  const options = {}
  for (let index = 0; index < args.length; index += 2) {
    const field = { '--output': 'output', '--site': 'siteDirectory' }[args[index]]
    const value = args[index + 1]
    if (!field || !value || value.startsWith('--') || options[field]) throw new Error('Supply --output <new-directory> and optional --site <prepared-update-directory>.')
    options[field] = value
  }
  const report = await prepareGithubSource(options)
  console.log(`[github-source] ${report.files.length} files; ${report.totalBytes} bytes; version=${report.version}; publishing=disabled`)
  console.log(`[github-source] Review ${join(resolve(options.output), 'upload-manifest.json')} before authorizing any upload.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`[github-source] ${error.message}`); process.exitCode = 1 })
}
