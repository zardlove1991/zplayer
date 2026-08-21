import { describe, expect, it } from 'vitest'
import { getPlaybackSkipPlan } from '../playback-skip'

describe('getPlaybackSkipPlan', () => {
  it('keeps resume progress when skipping is disabled', () => {
    expect(getPlaybackSkipPlan({
      enabled: false,
      resumeAt: 20,
      skipHeadSeconds: 90,
      skipEndSeconds: 90,
      duration: 1800,
    })).toEqual({ startAt: 20, outroStartTime: null })
  })

  it('starts at the later of resume progress and intro skip point', () => {
    expect(getPlaybackSkipPlan({
      enabled: true,
      resumeAt: 20,
      skipHeadSeconds: 90,
      skipEndSeconds: 90,
      duration: 1800,
    })).toEqual({ startAt: 90, outroStartTime: 1710 })
  })

  it('does not skip the ending when duration is unknown or too short', () => {
    expect(getPlaybackSkipPlan({
      enabled: true,
      resumeAt: 0,
      skipHeadSeconds: 90,
      skipEndSeconds: 90,
      duration: Number.NaN,
    }).outroStartTime).toBeNull()

    expect(getPlaybackSkipPlan({
      enabled: true,
      resumeAt: 0,
      skipHeadSeconds: 0,
      skipEndSeconds: 90,
      duration: 80,
    }).outroStartTime).toBeNull()
  })

  it('avoids overlapping intro and outro skip points', () => {
    expect(getPlaybackSkipPlan({
      enabled: true,
      resumeAt: 0,
      skipHeadSeconds: 120,
      skipEndSeconds: 90,
      duration: 180,
    })).toEqual({ startAt: 0, outroStartTime: 90 })
  })
})
