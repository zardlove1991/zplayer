export interface LyricLine {
  time: number
  text: string
}

export function parseLyrics(raw: string): LyricLine[] {
  if (!raw) return []
  const lines: LyricLine[] = []
  for (const line of raw.split('\n')) {
    const match = line.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/)
    if (match) {
      const time = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / (match[3].length === 3 ? 1000 : 100)
      lines.push({ time, text: match[4].trim() })
    }
  }
  return lines
}

export function findActiveLyricIndex(lines: LyricLine[], currentTime: number): number {
  let idx = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= currentTime) idx = i
    else break
  }
  return idx
}
