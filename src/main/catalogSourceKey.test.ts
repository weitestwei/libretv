import { describe, expect, it } from 'vitest'
import type { SourceConfig } from '@shared/types'
import { catalogSourceKey } from './catalogSourceKey'

const source: SourceConfig = {
  id: 'source', name: 'Source', api: 'https://api.example.test/vod', enabled: true,
  allowLocalNetwork: false, createdAt: 1,
  headers: { referer: 'https://private.example.test/secret', userAgent: 'private-source-agent' }
}

describe('catalogSourceKey', () => {
  it('is stable across source/header insertion order and irrelevant timestamps', () => {
    const second = { ...source, id: 'second' }
    const reordered = {
      ...source, createdAt: 999,
      headers: { userAgent: source.headers?.userAgent, referer: source.headers?.referer }
    }
    expect(catalogSourceKey([source, second], 'default-agent'))
      .toBe(catalogSourceKey([second, reordered], 'default-agent'))
  })

  it.each<Partial<SourceConfig>>([
    { id: 'another' }, { name: 'Renamed' }, { api: 'https://new.example.test/vod' },
    { enabled: false }, { allowLocalNetwork: true },
    { headers: { ...source.headers, referer: 'https://changed.example.test/' } },
    { headers: { ...source.headers, userAgent: 'changed-source-agent' } }
  ])('includes source identity field %j', (patch) => {
    expect(catalogSourceKey([{ ...source, ...patch }], 'default-agent'))
      .not.toBe(catalogSourceKey([source], 'default-agent'))
  })

  it('includes the current default UA even with a source override', () => {
    expect(catalogSourceKey([source], 'default-new'))
      .not.toBe(catalogSourceKey([source], 'default-old'))
  })

  it('hashes private header values and source metadata instead of embedding them', () => {
    const key = catalogSourceKey([source], 'private-default-agent')
    expect(key).toMatch(/^catalog-v1:[a-f0-9]{64}$/)
    expect(key).not.toContain('private')
    expect(key).not.toContain(source.api)
  })

  it('normalizes absent consent and undefined header values', () => {
    const absent = { ...source, headers: undefined, allowLocalNetwork: undefined }
    expect(catalogSourceKey([absent], 'ua'))
      .toBe(catalogSourceKey([{ ...absent, allowLocalNetwork: false, headers: { referer: undefined } }], 'ua'))
  })

  it('does not confuse source ids containing delimiters with a different source set', () => {
    expect(catalogSourceKey([{ ...source, id: 'a,b' }, { ...source, id: 'c' }], 'ua'))
      .not.toBe(catalogSourceKey([{ ...source, id: 'a' }, { ...source, id: 'b,c' }], 'ua'))
  })
})
