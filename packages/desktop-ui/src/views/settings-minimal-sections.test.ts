import { describe, expect, it } from 'vitest'
import { MINIMAL_SETTINGS_SECTIONS, resolveMinimalSettingsSection } from './settings-minimal-sections'

describe('minimal settings sections', () => {
  it('只有四项', () => {
    expect(MINIMAL_SETTINGS_SECTIONS).toEqual(['content-sources', 'playback', 'appearance', 'about'])
  })
  it('已知值原样返回', () => {
    expect(resolveMinimalSettingsSection('playback')).toBe('playback')
  })
  it('未知值回退到源管理', () => {
    expect(resolveMinimalSettingsSection('tvbox')).toBe('content-sources')
  })
})