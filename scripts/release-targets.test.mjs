import assert from 'node:assert/strict'
import test from 'node:test'
import { extractDistribution, getDistribution, GITHUB_REPOSITORY, GITHUB_UPDATE_URL } from './release-targets.mjs'

test('build targets keep legacy and GitHub package identities separate', () => {
  assert.deepEqual(getDistribution(), { name: 'legacy', applicationId: 'com.libretv.mobile', updateUrl: '' })
  assert.deepEqual(getDistribution('github'), {
    name: 'github', applicationId: 'io.github.weitestwei.libretv', updateUrl: 'https://weitestwei.github.io/libretv/latest.json'
  })
  assert.equal(Object.isFrozen(getDistribution('github')), true)
  assert.equal(GITHUB_REPOSITORY, 'weitestwei/libretv')
  assert.equal(new URL(GITHUB_UPDATE_URL).protocol, 'https:')
})

test('unknown target names cannot select a package identity', () => {
  for (const value of ['', 'GitHub', 'other', null, {}, 'github --info']) {
    assert.throws(() => getDistribution(value), /legacy or github/)
  }
})

test('extracts either distribution syntax while preserving command validation', () => {
  for (const args of [['--distribution', 'github', '--check'], ['--check', '--distribution=github']]) {
    assert.deepEqual(extractDistribution(args), { distribution: getDistribution('github'), args: ['--check'] })
  }
  assert.deepEqual(extractDistribution(['--help']), { distribution: getDistribution(), args: ['--help'] })
  assert.deepEqual(extractDistribution(['--unexpected']), { distribution: getDistribution(), args: ['--unexpected'] })
})

test('missing, invalid and duplicate distribution selections fail', () => {
  for (const args of [
    ['--distribution'], ['--distribution='], ['--distribution', '--check'], ['--distribution=other'],
    ['--distribution=github', '--distribution=github'], ['--distribution', 'legacy', '--distribution', 'github']
  ]) assert.throws(() => extractDistribution(args), /Distribution|distribution/)
})
