/**
 * 分享海报生成（海报墙）：把当前影片封面装裱成挂在深色墙面上的一幅海报，
 * 配美术馆式标签（片名 / 集数 / 来源）与二维码（扫码跳转当前剧集播放地址），
 * 输出 1080×1620 PNG dataURL，直接复用 zplayer:share 系列分享链路。
 *
 * 封面经主进程 zplayer:fetch(arraybuffer) 拉取：绕开图床 CORS 与 Referer 防盗链
 * （buildResourceHeaders 注入），data URL 绘制不污染画布，导出 PNG 不会 throw。
 * 海报主色从封面采样：墙面辉光、eyebrow 短棒都由封面自身颜色点亮，每部片气质不同。
 */
import { toDataURL } from 'qrcode'
import { getDesktopPlatform } from '@/platform/current'

export interface PosterOptions {
  title: string
  /** 「第 3 集 / 共 36 集」这类集数描述 */
  episodeLabel: string
  /** 片源名（站点名），可为空 */
  sourceName: string
  coverUrl: string
  /** 二维码内容：当前剧集播放地址 */
  qrPayload: string
}

export interface PosterResult {
  dataUrl: string
  width: number
  height: number
}

const W = 1080
const H = 1620
const MARGIN = 136
const FONT_STACK = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif'
const INK = '#F4F1E8'
const INK_MUTED = 'rgba(244, 241, 232, 0.55)'
const INK_FAINT = 'rgba(244, 241, 232, 0.42)'

/** 弹窗实时卡正/背面二维码（与 PNG 烧录同一 payload、同一配色参数，唯一配置源） */
export async function generateQrDataUrl(payload: string): Promise<string> {
  return toDataURL(payload, {
    margin: 0,
    width: 344,
    errorCorrectionLevel: 'M',
    color: { dark: '#12121A', light: '#FFFFFF' },
  })
}

/** 主进程拉封面（带 Referer 注入 / 绕 CORS），返回 data URL；失败返回 null */
async function loadCoverDataUrl(url: string): Promise<string | null> {
  if (!url) return null
  try {
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:fetch', {
      url,
      responseType: 'arraybuffer',
      timeout: 15000,
    })) as { statusCode?: number, data?: string, contentType?: string } | undefined
    if (res?.statusCode === 200 && typeof res.data === 'string' && res.data.length > 64) {
      return `data:${res.contentType || 'image/jpeg'};base64,${res.data}`
    }
  }
  catch {
    // 图床挂了就走无封面兜底，不阻塞海报生成
  }
  return null
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('封面图解码失败'))
    img.src = src
  })
}

/** CSS-HSL 颜色（hsla 逗号语法，canvas fillStyle 通用） */
function hsla(h: number, s: number, l: number, a = 1): string {
  return `hsla(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%, ${a})`
}

/** 从封面采样一枚饱和主色（圆形平均色相）；没有足够彩色像素时回退主题色 */
function sampleAccent(img: HTMLImageElement): string {
  try {
    const c = document.createElement('canvas')
    c.width = 32
    c.height = 32
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return fallbackAccent()
    ctx.drawImage(img, 0, 0, 32, 32)
    const { data } = ctx.getImageData(0, 0, 32, 32)
    let sumSin = 0
    let sumCos = 0
    let sumS = 0
    let n = 0
    for (let i = 0; i < data.length; i += 4) {
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2])
      if (s < 0.3 || l < 0.22 || l > 0.72) continue
      const rad = (h * Math.PI) / 180
      sumSin += Math.sin(rad)
      sumCos += Math.cos(rad)
      sumS += s
      n++
    }
    if (n < 8) return fallbackAccent()
    const hue = ((Math.atan2(sumSin / n, sumCos / n) * 180) / Math.PI + 360) % 360
    const sat = Math.min(78, Math.max(45, (sumS / n) * 115))
    return hsla(hue, sat, 58)
  }
  catch {
    return fallbackAccent()
  }
}

function fallbackAccent(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  return v || '#5B8CFF'
}

/** 采样色统一成 [h, s, l] 数值，供派生（透明辉光 / 压暗面板色） */
function parseAccent(accent: string): [number, number, number] {
  if (accent.startsWith('#')) {
    const n = Number.parseInt(accent.slice(1), 16)
    return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255)
  }
  return accent.replace(/^hsla?\(|\)$/g, '').split(',').map(v => Number.parseFloat(v)) as [number, number, number]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l * 100]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
  else if (max === gn) h = ((bn - rn) / d + 2) * 60
  else h = ((rn - gn) / d + 4) * 60
  return [h, s * 100, l * 100]
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 标题分词：CJK 逐字可断，拉丁串成词 */
function tokenize(text: string): string[] {
  const tokens: string[] = []
  let buf = ''
  for (const ch of text) {
    if (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) || ch === ' ') {
      if (buf) {
        tokens.push(buf)
        buf = ''
      }
      tokens.push(ch === ' ' ? ' ' : ch)
    }
    else {
      buf += ch
    }
  }
  if (buf) tokens.push(buf)
  return tokens
}

function breakLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const token of tokenize(text)) {
    const next = line + token
    if (next.trim() && ctx.measureText(next.trim()).width > maxWidth && line.trim()) {
      lines.push(line.trim())
      line = token === ' ' ? '' : token
    }
    else {
      line = next
    }
  }
  if (line.trim()) lines.push(line.trim())
  return lines
}

/** 标题自动排版：从大到小试字号，仍放不下就截断省略 */
function layoutTitle(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): { lines: string[], size: number } {
  for (const size of [62, 54, 46, 40]) {
    ctx.font = `bold ${size}px ${FONT_STACK}`
    const lines = breakLines(ctx, text, maxWidth)
    if (lines.length <= maxLines) return { lines, size }
  }
  ctx.font = `bold 40px ${FONT_STACK}`
  const lines = breakLines(ctx, text, maxWidth).slice(0, maxLines)
  let last = lines[maxLines - 1] ?? ''
  while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1)
  lines[maxLines - 1] = `${last}…`
  return { lines, size: 40 }
}

/** 无封面兜底：主题色渐变板 + 字标，保持构图不塌 */
function drawCoverFallback(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, accent: string) {
  const [ah, as] = parseAccent(accent)
  const grad = ctx.createLinearGradient(x, y, x + w, y + h)
  grad.addColorStop(0, hsla(0, 0, 14))
  grad.addColorStop(0.65, hsla(ah, Math.min(60, as * 0.8), 20))
  grad.addColorStop(1, '#0D0D12')
  ctx.fillStyle = grad
  ctx.fillRect(x, y, w, h)
  ctx.font = `bold 44px ${FONT_STACK}`
  ctx.fillStyle = INK_FAINT
  ctx.textAlign = 'center'
  ctx.fillText('zplayer', x + w / 2, y + h / 2)
  ctx.textAlign = 'left'
}

async function drawQrCard(ctx: CanvasRenderingContext2D, payload: string, x: number, y: number, size: number) {
  const qrDataUrl = await generateQrDataUrl(payload)
  const qr = await loadImage(qrDataUrl)
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.38)'
  ctx.shadowBlur = 26
  ctx.shadowOffsetY = 8
  ctx.fillStyle = '#FFFFFF'
  roundRect(ctx, x, y, size, size, 18)
  ctx.fill()
  ctx.restore()
  const inset = 22
  ctx.drawImage(qr, x + inset, y + inset, size - inset * 2, size - inset * 2)
  ctx.font = `26px ${FONT_STACK}`
  ctx.fillStyle = INK_FAINT
  ctx.textAlign = 'center'
  ctx.fillText('扫码接着看', x + size / 2, y + size + 44)
  ctx.textAlign = 'left'
}

export async function generateSharePoster(opts: PosterOptions): Promise<PosterResult> {
  const coverDataUrl = await loadCoverDataUrl(opts.coverUrl)
  const cover = coverDataUrl ? await loadImage(coverDataUrl).catch(() => null) : null
  const accent = cover ? sampleAccent(cover) : fallbackAccent()

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画布不可用')

  // ── 布局：封面框高按封面比例收放，竖高封面顶部起排，横矮封面整组垂直居中 ──
  const frameW = W - MARGIN * 2
  const ratio = cover ? cover.naturalHeight / cover.naturalWidth : 1.5
  const frameH = Math.min(1120, Math.max(560, Math.round(frameW * ratio)))
  const GAP = 52
  const LABEL_H = 268
  const top = frameH >= 900 ? 104 : Math.max(104, Math.round((H - frameH - GAP - LABEL_H) / 2) - 12)
  const labelTop = top + frameH + GAP

  // ── 墙面：封面自己成为墙面——模糊放大铺满整幅（亮封面亮底、暗封面暗底，留白即封面的延伸色），
  // 再叠压暗渐变保证标签/二维码区文字对比；无封面时退回深色渐变 ──
  if (cover) {
    // 先缩到 90px 小图（双线性放大天然糊化），再放大铺满 + filter blur，双重省性能且糊得均匀
    const small = document.createElement('canvas')
    small.width = 90
    small.height = Math.max(1, Math.round(90 * cover.naturalHeight / cover.naturalWidth))
    small.getContext('2d')?.drawImage(cover, 0, 0, small.width, small.height)
    const scale = Math.max(W / small.width, H / small.height)
    const dw = small.width * scale
    const dh = small.height * scale
    ctx.save()
    ctx.filter = 'blur(26px) saturate(1.12) brightness(0.86)'
    ctx.drawImage(small, (W - dw) / 2, (H - dh) / 2, dw, dh)
    ctx.restore()
    const dim = ctx.createLinearGradient(0, 0, 0, H)
    dim.addColorStop(0, 'rgba(10, 10, 16, 0.34)')
    dim.addColorStop(0.55, 'rgba(10, 10, 16, 0.5)')
    dim.addColorStop(1, 'rgba(8, 8, 12, 0.8)')
    ctx.fillStyle = dim
    ctx.fillRect(0, 0, W, H)
  }
  else {
    const wall = ctx.createLinearGradient(0, 0, 0, H)
    wall.addColorStop(0, '#1B1B22')
    wall.addColorStop(1, '#0C0C11')
    ctx.fillStyle = wall
    ctx.fillRect(0, 0, W, H)
  }

  // ── 封面装裱：软阴影垫板 + object-cover 居中裁切 + 顶部受光 + 发丝描边 ──
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.6)'
  ctx.shadowBlur = 70
  ctx.shadowOffsetY = 30
  ctx.fillStyle = '#141419'
  ctx.fillRect(MARGIN, top, frameW, frameH)
  ctx.restore()
  if (cover) {
    const scale = Math.max(frameW / cover.naturalWidth, frameH / cover.naturalHeight)
    const dw = cover.naturalWidth * scale
    const dh = cover.naturalHeight * scale
    ctx.save()
    roundRect(ctx, MARGIN, top, frameW, frameH, 4)
    ctx.clip()
    ctx.drawImage(cover, MARGIN + (frameW - dw) / 2, top + (frameH - dh) / 2, dw, dh)
    const sheen = ctx.createLinearGradient(0, top, 0, top + 140)
    sheen.addColorStop(0, 'rgba(255,255,255,0.1)')
    sheen.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = sheen
    ctx.fillRect(MARGIN, top, frameW, 140)
    ctx.restore()
  }
  else {
    drawCoverFallback(ctx, MARGIN, top, frameW, frameH, accent)
  }
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
  ctx.lineWidth = 1.5
  roundRect(ctx, MARGIN + 0.75, top + 0.75, frameW - 1.5, frameH - 1.5, 4)
  ctx.stroke()

  // ── 美术馆标签：主色短棒 + 片名 + 集数/来源，右侧让位给二维码 ──
  const qrSize = 216
  const qrX = W - MARGIN - qrSize
  const textWidth = qrX - MARGIN - 28
  ctx.fillStyle = accent
  roundRect(ctx, MARGIN, labelTop + 2, 40, 6, 3)
  ctx.fill()
  const { lines, size } = layoutTitle(ctx, opts.title, textWidth, 2)
  ctx.font = `bold ${size}px ${FONT_STACK}`
  ctx.fillStyle = INK
  const lineH = Math.round(size * 1.22)
  let ty = labelTop + 22 + size
  for (const line of lines) {
    ctx.fillText(line, MARGIN, ty)
    ty += lineH
  }
  const meta = [opts.episodeLabel, opts.sourceName && `来源 ${opts.sourceName}`].filter(Boolean).join(' · ')
  if (meta) {
    const spaced = ctx as CanvasRenderingContext2D & { letterSpacing?: string }
    ctx.font = `27px ${FONT_STACK}`
    if (spaced.letterSpacing !== undefined) spaced.letterSpacing = '3px'
    ctx.fillStyle = INK_MUTED
    ctx.fillText(meta, MARGIN, labelTop + 22 + lines.length * lineH + 34)
    if (spaced.letterSpacing !== undefined) spaced.letterSpacing = '0px'
  }

  // ── 二维码卡 + 字标 ──
  await drawQrCard(ctx, opts.qrPayload, qrX, labelTop, qrSize)
  const brand = ctx as CanvasRenderingContext2D & { letterSpacing?: string }
  ctx.font = `bold 30px ${FONT_STACK}`
  if (brand.letterSpacing !== undefined) brand.letterSpacing = '6px'
  ctx.fillStyle = INK_FAINT
  ctx.fillText('zplayer', MARGIN, H - 52)
  if (brand.letterSpacing !== undefined) brand.letterSpacing = '0px'

  return { dataUrl: canvas.toDataURL('image/png'), width: W, height: H }
}
