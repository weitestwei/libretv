import assert from 'node:assert/strict'
import test from 'node:test'
import { parseWindowsArgs, windowsBuildConfiguration, windowsBuildEnvironment } from './build-windows.mjs'
import { GITHUB_UPDATE_URL } from './release-targets.mjs'

// Synthetic environments only: no host signing variables, credentials or dotenv files are read.
test('explicit Windows modes stay isolated and manual defaults to the GitHub distribution', () => {
  assert.deepEqual(parseWindowsArgs(['--help']), { help: true })
  assert.equal(parseWindowsArgs(['--unsigned']).distribution.name, 'legacy')
  assert.equal(parseWindowsArgs(['--release', '--distribution=github']).distribution.name, 'github')
  const manual = parseWindowsArgs(['--unsigned-manual', '--check'])
  assert.equal(manual.mode, '--unsigned-manual')
  assert.equal(manual.check, true)
  assert.equal(manual.distribution.name, 'github')
  for (const args of [[], ['--unsigned-manual', '--release'], ['--unsigned', '--unsigned'],
    ['--unsigned-manual', '--distribution', 'legacy'], ['--unsigned-manual', '--distribution', 'unknown'],
    ['--unsigned-manual', '--distribution', 'github', '--distribution=github'],
    ['--unsigned', '--check', '--check'], ['--unsigned-manual', '--publish'], ['--worker']]) {
    assert.throws(() => parseWindowsArgs(args))
  }
})

test('unsigned workers strip signing backends without reading synthetic credential values', () => {
  const supplied = { PATH: 'synthetic-path', LIBRETV_WINDOWS_UPDATE_MODE: 'signed', LIBRETV_UPDATE_URL: 'https://untrusted.example.test/latest.json' }
  for (const name of ['WIN_CSC_LINK', 'CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'CSC_KEY_PASSWORD',
    'LIBRETV_RELEASE_STORE_PASSWORD', 'ORG_GRADLE_PROJECT_releaseKeyPassword', 'AZURE_CLIENT_SECRET',
    'TRUSTED_SIGNING_TOKEN', 'SIGNTOOL_PASSWORD', 'SM_API_KEY', 'DIGICERT_TOKEN', 'SIGNPATH_TOKEN', 'DEBUG', 'ELECTRON_BUILDER_DEBUG']) {
    // DEBUG values are not signing credentials; they are removed separately by the worker.
    if (['DEBUG', 'ELECTRON_BUILDER_DEBUG'].includes(name)) supplied[name] = 'synthetic-debug'
    else Object.defineProperty(supplied, name, { enumerable: true, get() { throw new Error('Credential getter must never be evaluated') } })
  }
  for (const mode of ['--unsigned-manual', '--unsigned']) {
    const env = windowsBuildEnvironment(mode, 'github', supplied)
    assert.deepEqual(env, {
      PATH: 'synthetic-path', LIBRETV_WINDOWS_UPDATE_MODE: mode === '--unsigned-manual' ? 'manual' : 'signed',
      LIBRETV_UPDATE_URL: GITHUB_UPDATE_URL, CSC_IDENTITY_AUTO_DISCOVERY: 'false'
    })
  }
})

test('every worker pins its update mode and GitHub URL; legacy preserves an explicit update URL', () => {
  const supplied = { LIBRETV_WINDOWS_UPDATE_MODE: 'manual', LIBRETV_UPDATE_URL: 'https://legacy.example.test/latest.json' }
  for (const mode of ['--release', '--unsigned', '--unsigned-manual']) {
    const env = windowsBuildEnvironment(mode, 'github', supplied)
    assert.equal(env.LIBRETV_WINDOWS_UPDATE_MODE, mode === '--unsigned-manual' ? 'manual' : 'signed')
    assert.equal(env.LIBRETV_UPDATE_URL, GITHUB_UPDATE_URL)
  }
  for (const mode of ['--unsigned', '--release']) {
    assert.equal(windowsBuildEnvironment(mode, 'legacy', supplied).LIBRETV_UPDATE_URL, supplied.LIBRETV_UPDATE_URL)
    assert.equal(windowsBuildEnvironment(mode, 'legacy', {}).LIBRETV_UPDATE_URL, '')
  }
  assert.throws(() => windowsBuildEnvironment('--unsigned-manual', 'legacy', {}))
  assert.throws(() => windowsBuildEnvironment('--unknown', 'github', {}))
})

test('manual packaging preserves resource editing and disables all configured signing backends', () => {
  const config = windowsBuildConfiguration('--unsigned-manual', '/synthetic/manual-output')
  assert.equal(config.forceCodeSigning, false)
  assert.equal(config.publish, null)
  assert.equal(config.directories.output, '/synthetic/manual-output')
  assert.equal(config.win.signAndEditExecutable, true)
  assert.equal(config.win.signExecutable, false)
  assert.equal(config.win.forceCodeSigning, false)
  assert.equal(config.cscLink, null)
  assert.equal(config.win.cscLink, null)
  assert.equal(config.win.signtoolOptions, null)
  assert.equal(config.win.azureSignOptions, null)
  assert.match(config.nsis.artifactName, /-UNSIGNED-MANUAL\.\$\{ext\}$/)
  assert.match(config.portable.artifactName, /-UNSIGNED-MANUAL\.\$\{ext\}$/)
})

test('legacy unsigned-test and signed packaging policies retain distinct labels and signing behavior', () => {
  const unsigned = windowsBuildConfiguration('--unsigned', '/synthetic/test-output')
  assert.equal(unsigned.win.signAndEditExecutable, false)
  assert.equal(unsigned.win.signExecutable, false)
  assert.match(unsigned.nsis.artifactName, /UNSIGNED-TEST/)
  const signed = windowsBuildConfiguration('--release', '/synthetic/signed-output')
  assert.equal(signed.forceCodeSigning, true)
  assert.equal(signed.win.signAndEditExecutable, true)
  assert.equal(signed.win.signExecutable, true)
  assert.deepEqual(signed.win.signtoolOptions.signingHashAlgorithms, ['sha256'])
  assert.equal(signed.publish, null)
  assert.equal(signed.nsis, undefined)
  assert.throws(() => windowsBuildConfiguration('--unknown', '/synthetic'))
})
