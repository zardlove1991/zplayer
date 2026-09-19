import { describe, expect, it } from 'vitest'
import { isCatchupSupported, parseCatchupMode, renderCatchupUrl } from '../catchup'
import { parseM3uSource, resolveCatchup } from '../iptvParser'

// 渲染时钟固定 +08:00：用 UTC instant 构造起止时间，断言 +08 墙钟（与设备时区无关）
// UTC 04:00 / 05:00 = 北京时间 12:00 / 13:00
const START = Date.UTC(2026, 8, 19, 4, 0, 0)
const END = Date.UTC(2026, 8, 19, 5, 0, 0)

describe('parseCatchupMode', () => {
  it('splits mode at the first dash (source may contain dashes)', () => {
    expect(parseCatchupMode('append-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}')).toBe('append')
    expect(parseCatchupMode('default-http://catchup.example.com/ch1')).toBe('default')
  })
})

describe('isCatchupSupported', () => {
  it('true for append/default modes', () => {
    expect(isCatchupSupported('append-?x=${(b)yyyyMMddHHmmss}')).toBe(true)
    expect(isCatchupSupported('default-http://x/catchup')).toBe(true)
  })

  it('false for missing/unsupported templates', () => {
    expect(isCatchupSupported(undefined)).toBe(false)
    expect(isCatchupSupported('')).toBe(false)
    expect(isCatchupSupported('shift-${(b)unix}')).toBe(false)
    expect(isCatchupSupported('2-${(b)yyyyMMddHHmmss}')).toBe(false)
  })
})

describe('renderCatchupUrl', () => {
  it('renders diyp append template with playbackbegin/playbackend', () => {
    const url = renderCatchupUrl(
      'append-?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}',
      START,
      END,
      'http://stream.example.com/cctv1.m3u8',
    )
    expect(url).toBe('http://stream.example.com/cctv1.m3u8?playbackbegin=20260919120000&playbackend=20260919130000')
  })

  it('joins with & when channel URL already has a query', () => {
    const url = renderCatchupUrl(
      'append-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}',
      START,
      END,
      'http://stream.example.com/live.m3u8?sign=abc',
    )
    expect(url).toBe('http://stream.example.com/live.m3u8?sign=abc&playseek=20260919120000-20260919130000')
  })

  it('round-trips the PLTV/TVOD auto playseek template from resolveCatchup', () => {
    const playback = resolveCatchup('http://x/PLTV/88888888/224/3221225618/index.m3u8', '', '')
    expect(playback).toBe('append-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}')
    const url = renderCatchupUrl(playback, START, END, 'http://x/PLTV/88888888/224/3221225618/index.m3u8')
    expect(url).toBe('http://x/PLTV/88888888/224/3221225618/index.m3u8?playseek=20260919120000-20260919130000')
  })

  it('supports custom placeholder formats (unix / short date + literals)', () => {
    expect(renderCatchupUrl('append-?utc=${(b)unix}', START, END, 'http://x/live.m3u8'))
      .toBe(`http://x/live.m3u8?utc=${Math.floor(START / 1000)}`)
    expect(renderCatchupUrl('append-?date=${(b)yyyyMMdd}T${(e)HH}h', START, END, 'http://x/live.m3u8'))
      .toBe('http://x/live.m3u8?date=20260919T13h')
  })

  it('renders the fixed +08:00 wall clock regardless of device timezone', () => {
    // UTC 16:30 → 北京时间次日 00:30
    const ts = Date.UTC(2026, 8, 19, 16, 30, 0)
    expect(renderCatchupUrl('append-?t=${(b)yyyyMMddHHmmss}', ts, ts, 'http://x/live.m3u8'))
      .toBe('http://x/live.m3u8?t=20260920003000')
  })

  it('handles &-prefixed and bare fragments in append mode', () => {
    expect(renderCatchupUrl('append-&playseek=${(b)yyyyMMddHHmmss}', START, END, 'http://x/live.m3u8?sign=1'))
      .toBe('http://x/live.m3u8?sign=1&playseek=20260919120000')
    expect(renderCatchupUrl('append-&playseek=${(b)yyyyMMddHHmmss}', START, END, 'http://x/live.m3u8'))
      .toBe('http://x/live.m3u8?playseek=20260919120000')
    expect(renderCatchupUrl('append-playback/2026/09/19', START, END, 'http://x/live.m3u8'))
      .toBe('http://x/live.m3u8?playback/2026/09/19')
  })

  it('keeps dashes in default-mode source URLs (mode splits at first dash only)', () => {
    expect(renderCatchupUrl('default-http://cu.example.com/get-ch1?ts=${(b)unix}', START, END, 'http://x/live.m3u8'))
      .toBe(`http://cu.example.com/get-ch1?ts=${Math.floor(START / 1000)}`)
  })

  it('renders default mode as full URL replacement', () => {
    const url = renderCatchupUrl(
      'default-http://catchup.example.com/ch1?start=${(b)yyyyMMddHHmmss}&end=${(e)yyyyMMddHHmmss}',
      START,
      END,
      'http://live.example.com/ch1.m3u8',
    )
    expect(url).toBe('http://catchup.example.com/ch1?start=20260919120000&end=20260919130000')
  })

  it('returns null for default mode whose rendered source is not a full URL', () => {
    expect(renderCatchupUrl('default-?playseek=${(b)yyyyMMddHHmmss}', START, END, 'http://x/live.m3u8')).toBeNull()
  })

  it('returns null for unsupported modes (never hard-code a catchup URL client-side)', () => {
    expect(renderCatchupUrl('shift-${(b)unix}', START, END, 'http://x/live.m3u8')).toBeNull()
  })

  it('returns null when a placeholder format is unrecognizable', () => {
    expect(renderCatchupUrl('append-?x=${(b)foo}&y=${(e)yyyyMMddHHmmss}', START, END, 'http://x/live.m3u8')).toBeNull()
  })

  it('returns null for malformed playback strings', () => {
    expect(renderCatchupUrl('', START, END, 'http://x/live.m3u8')).toBeNull()
    expect(renderCatchupUrl('append', START, END, 'http://x/live.m3u8')).toBeNull()
  })
})

describe('parse → render integration', () => {
  it('m3u catchup attrs flow through Channel.playback into a replay URL', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="cctv1" catchup="append" catchup-source="?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}",CCTV-1',
      'http://stream.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(isCatchupSupported(channels[0].playback)).toBe(true)
    expect(renderCatchupUrl(channels[0].playback!, START, END, channels[0].routes[0].url))
      .toBe('http://stream.example.com/cctv1.m3u8?playbackbegin=20260919120000&playbackend=20260919130000')
  })

  it('sources without catchup stay unsupported (zbds-style lists keep "暂不支持时移")', () => {
    const m3u = [
      '#EXTM3U x-tvg-url="http://epg.51zmt.top:8000/e.xml"',
      '#EXTINF:-1 tvg-id="CCTV-1" tvg-name="CCTV1" group-title="央视频道", CCTV1',
      'http://74.91.26.218:82/live/cctv1hd.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels[0].playback).toBeUndefined()
    expect(isCatchupSupported(channels[0].playback)).toBe(false)
  })
})
