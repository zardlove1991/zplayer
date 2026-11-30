import { describe, expect, it } from 'vitest'
import { serializeSitesForExport } from './source-export'

describe('serializeSitesForExport', () => {
  it('输出 Site[] JSON，字段完整', () => {
    const text = serializeSitesForExport([
      { id: 'a', name: '源A', url: 'https://example.com/api', type: 't1', enabled: true },
    ])
    const parsed = JSON.parse(text)
    expect(Array.isArray(parsed)).toBe(true)
    expect(parsed[0]).toMatchObject({ id: 'a', name: '源A', url: 'https://example.com/api', type: 't1', enabled: true })
  })
})