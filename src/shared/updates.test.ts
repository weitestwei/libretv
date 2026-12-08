import { describe, expect, it } from 'vitest'
import { compareVersions, parseUpdateManifest, updateHttpsUrl } from './updates'

function manifest(): Record<string, unknown> {
  return {
    schemaVersion: 1, version: '0.6.4', publishedAt: '2026-12-07T08:00:00.000Z', notes: '修复搜索与续播',
    artifacts: [
      { platform: 'windows', arch: 'x64', kind: 'installer', url: 'https://updates.example/0.6.4/setup.exe', sha256: 'AB'.repeat(32), size: 120000000 },
      { platform: 'android', arch: 'universal', kind: 'apk', url: 'https://updates.example/0.6.4/app.apk', sha256: 'cd'.repeat(32), size: 9000000, versionCode: 16 }
    ]
  }
}

describe('online update manifest', () => {
  it('compares numeric release versions, including multi-digit parts', () => {
    expect(compareVersions('0.6.10', '0.6.9')).toBe(1)
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1)
    expect(compareVersions('0.6.4', '0.6.4')).toBe(0)
    expect(compareVersions('0.6.3', '0.6.4')).toBe(-1)
  })

  it.each(['v0.6.4', '0.6.4-beta', '00.6.4', '0.6', '0.-1.4', '0.6.9007199254740992'])('rejects ambiguous version %s', (version) => {
    expect(() => compareVersions(version, '0.6.4')).toThrow()
  })

  it('accepts both target platforms and normalizes hashes', () => {
    const parsed = parseUpdateManifest(manifest())
    expect(parsed.artifacts).toHaveLength(2)
    expect(parsed.artifacts[0].sha256).toBe('ab'.repeat(32))
    expect(parsed.artifacts[1].versionCode).toBe(16)
  })

  it.each([
    ['schemaVersion', 2], ['version', '0.6.4-preview'], ['publishedAt', 'yesterday'], ['notes', 3], ['artifacts', []]
  ])('rejects malformed %s', (field, value) => {
    expect(() => parseUpdateManifest({ ...manifest(), [field]: value })).toThrow()
  })

  it.each([
    { size: 0 }, { size: 2 ** 31 + 1 }, { size: 1.5 }, { sha256: 'abc' },
    { url: 'http://updates.example/app.apk' }, { versionCode: 0 }, { versionCode: 1.5 }, { versionCode: 2147483648 },
    { arch: 'x64' }, { kind: 'installer' }
  ])('rejects malformed Android artifact %j', (patch) => {
    const input = manifest()
    const artifacts = input.artifacts as Array<Record<string, unknown>>
    input.artifacts = [{ ...artifacts[1], ...patch }]
    expect(() => parseUpdateManifest(input)).toThrow()
  })

  it('rejects duplicate platform/architecture/package targets', () => {
    const input = manifest()
    const artifacts = input.artifacts as Array<Record<string, unknown>>
    artifacts.push({ ...artifacts[0] })
    expect(() => parseUpdateManifest(input)).toThrow('重复')
  })

  it.each(['http://updates.example/latest.json', 'https://user:pass@updates.example/latest.json', 'https://updates.example/latest.json#fragment', 'file:///updates.json'])('rejects update URL %s', (url) => {
    expect(() => updateHttpsUrl(url)).toThrow()
  })
})
