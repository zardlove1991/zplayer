import { describe, expect, it } from 'vitest'
import type { IptvSource } from '../types'
import { isSyncStale } from '../types'
import { parseM3uSource, parseTxtSource, parseXmltv, detectIptvFormat } from '../iptvParser'
import { parseDiypJson, parseEpg } from '../iptvParser'

describe('parseM3uSource', () => {
  it('parses basic m3u with tvg-id and group', () => {
    const m3u = [
      '#EXTM3U x-tvg-url="https://epg.example.com/xmltv.xml"',
      '#EXTINF:-1 tvg-id="cctv1" tvg-name="CCTV1" tvg-logo="http://logo.png" group-title="央视",CCTV-1',
      'http://stream.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels, epgUrl } = parseM3uSource(m3u, 'src1')
    expect(epgUrl).toBe('https://epg.example.com/xmltv.xml')
    expect(channels).toHaveLength(1)
    expect(channels[0].name).toBe('CCTV-1')
    expect(channels[0].group).toBe('央视')
    expect(channels[0].tvgId).toBe('cctv1')
    expect(channels[0].logo).toBe('http://logo.png')
  })

  it('parses channel-level catchup-source from #EXTINF', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="cctv1" catchup="append" catchup-source="?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}",CCTV-1',
      'http://stream.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels[0].playback).toBe('append-?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}')
  })

  it('parses global catchup-source from #EXTM3U header as fallback', () => {
    const m3u = [
      '#EXTM3U catchup="default" catchup-source="?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}"',
      '#EXTINF:-1 tvg-id="cctv1",CCTV-1',
      'http://stream.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels[0].playback).toBe('default-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}')
  })

  it('auto-generates playseek template for PLTV/TVOD URLs', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1,CCTV-1',
      'http://stream.example.com/PLTV/88888888/224/3221225618/index.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels[0].playback).toContain('append-')
    expect(channels[0].playback).toContain('playseek')
  })

  it('channel-level catchup overrides global catchup', () => {
    const m3u = [
      '#EXTM3U catchup="default" catchup-source="?global-template"',
      '#EXTINF:-1 catchup="append" catchup-source="?channel-template",CCTV-1',
      'http://stream.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels[0].playback).toBe('append-?channel-template')
  })

  it('no playback when no catchup attributes and not PLTV/TVOD', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="cctv1",CCTV-1',
      'http://stream.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels[0].playback).toBeUndefined()
  })

  it('merges multi-route channels with same name and group', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 group-title="央视",CCTV-1',
      'http://stream1.example.com/cctv1.m3u8',
      '#EXTINF:-1 group-title="央视",CCTV-1',
      'http://stream2.example.com/cctv1.m3u8',
    ].join('\n')
    const { channels } = parseM3uSource(m3u, 'src1')
    expect(channels).toHaveLength(1)
    expect(channels[0].routes).toHaveLength(2)
  })
})

describe('parseTxtSource', () => {
  it('parses txt format with groups', () => {
    const txt = [
      '央视,#genre#',
      'CCTV-1,http://stream.example.com/cctv1.m3u8',
      'CCTV-2,http://stream.example.com/cctv2.m3u8$logo.png',
    ].join('\n')
    const channels = parseTxtSource(txt, 'src1')
    expect(channels).toHaveLength(2)
    expect(channels[0].group).toBe('央视')
    expect(channels[0].name).toBe('CCTV-1')
    expect(channels[1].routes[0].logo).toBe('logo.png')
  })
})

describe('detectIptvFormat', () => {
  it('detects m3u format', () => {
    expect(detectIptvFormat('#EXTM3U\n#EXTINF:-1,Test\nhttp://x')).toBe('m3u')
  })

  it('detects txt format', () => {
    expect(detectIptvFormat('央视,#genre#\nCCTV-1,http://x')).toBe('txt')
  })
})

describe('parseXmltv', () => {
  it('parses program entries', () => {
    const xml = `<tv>
      <programme channel="cctv1" start="20260627000000 +0800" stop="20260627003000 +0800">
        <title lang="zh">新闻联播</title>
      </programme>
    </tv>`
    const programs = parseXmltv(xml)
    expect(programs).toHaveLength(1)
    expect(programs[0].channelId).toBe('cctv1')
    expect(programs[0].title).toBe('新闻联播')
  })

  it('handles HTML entities in titles', () => {
    const xml = `<tv>
      <programme channel="cctv2" start="20260627000000 +0800" stop="20260627003000 +0800">
        <title>Tom &amp; Jerry</title>
      </programme>
    </tv>`
    const programs = parseXmltv(xml)
    expect(programs[0].title).toBe('Tom & Jerry')
  })
})

describe('parseDiypJson', () => {
  it('parses DIYP JSON with HH:mm time format', () => {
    const json = JSON.stringify({
      epg_data: [
        { channel: 'CCTV1', start: '20:00', end: '20:30', title: '新闻联播' },
        { channel: 'CCTV1', start: '20:30', end: '21:00', title: '天气预报' },
      ],
    })
    const programs = parseDiypJson(json)
    expect(programs).toHaveLength(2)
    expect(programs[0].channelId).toBe('CCTV1')
    expect(programs[0].title).toBe('新闻联播')
    // 20:00 北京时间 = 12:00 UTC
    const expectedHour = new Date(programs[0].start).getUTCHours()
    expect(expectedHour).toBe(12)
  })

  it('parses DIYP JSON with YYYYMMDDHHmmss time format', () => {
    const json = JSON.stringify({
      epg_data: [
        { channel: 'CCTV2', start: '20260627200000', end: '20260627203000', title: '焦点访谈' },
      ],
    })
    const programs = parseDiypJson(json)
    expect(programs).toHaveLength(1)
    expect(programs[0].title).toBe('焦点访谈')
    expect(programs[0].start).toBeGreaterThan(0)
  })

  it('uses fallbackChannelId when channel field missing', () => {
    const json = JSON.stringify({
      epg_data: [
        { start: '20:00', end: '20:30', title: '测试节目' },
      ],
    })
    const programs = parseDiypJson(json, 'CCTV3')
    expect(programs).toHaveLength(1)
    expect(programs[0].channelId).toBe('CCTV3')
  })

  it('returns empty array for invalid JSON', () => {
    expect(parseDiypJson('not json')).toEqual([])
  })

  it('returns empty array when epg_data missing', () => {
    expect(parseDiypJson(JSON.stringify({ other: [] }))).toEqual([])
  })
})

describe('parseEpg (auto-detect)', () => {
  it('dispatches to XMLTV for XML content', () => {
    const xml = '<tv><programme channel="ch1" start="20260627200000 +0800" stop="20260627203000 +0800"><title>XMLTV节目</title></programme></tv>'
    const programs = parseEpg(xml)
    expect(programs).toHaveLength(1)
    expect(programs[0].channelId).toBe('ch1')
  })

  it('dispatches to DIYP JSON for JSON content', () => {
    const json = JSON.stringify({
      epg_data: [
        { channel: 'ch2', start: '20:00', end: '20:30', title: 'DIYP节目' },
      ],
    })
    const programs = parseEpg(json)
    expect(programs).toHaveLength(1)
    expect(programs[0].channelId).toBe('ch2')
    expect(programs[0].title).toBe('DIYP节目')
  })
})

describe('isSyncStale', () => {
  it('returns true when never synced', () => {
    const source: IptvSource = { id: 's1', name: 'test', url: '', type: 'remote', enabled: true }
    expect(isSyncStale(source)).toBe(true)
  })

  it('returns false for recent sync', () => {
    const source: IptvSource = {
      id: 's1', name: 'test', url: '', type: 'remote', enabled: true,
      lastSyncAt: Date.now() - 5 * 60 * 1000, // 5 minutes ago
    }
    expect(isSyncStale(source)).toBe(false)
  })

  it('returns true for stale sync (over 30 min)', () => {
    const source: IptvSource = {
      id: 's1', name: 'test', url: '', type: 'remote', enabled: true,
      lastSyncAt: Date.now() - 35 * 60 * 1000,
    }
    expect(isSyncStale(source)).toBe(true)
  })

  it('respects custom threshold', () => {
    const source: IptvSource = {
      id: 's1', name: 'test', url: '', type: 'remote', enabled: true,
      lastSyncAt: Date.now() - 2 * 60 * 1000, // 2 minutes ago
    }
    expect(isSyncStale(source, 60 * 1000)).toBe(true) // 1 min threshold
    expect(isSyncStale(source, 5 * 60 * 1000)).toBe(false) // 5 min threshold
  })
})
