/**
 * 真实感设备渲染（Canvas 2D 离屏绘制，零依赖）
 *
 * 四端形态的「真实图片」来源：机身用渐变材质手绘（金属/玻璃质感），
 * 屏幕嵌入仓库里**真实的产品 UI 截图**（public/pic/*.webp、mobile-home.png）。
 * 相比手绘矢量线稿，访客看到的是真实设备 + 真实界面；相比外链图库照片，
 * 零版权风险、和品牌一致、且屏幕内容就是产品本身。
 *
 * 输出的画布交给 particle-morph-gpu 做 fullFrame 全采样 + 顶点色（原色还原）。
 * 注意：设备轮廓外保持全透明（alpha=0），fullFrame 采样靠 alpha 区分主体；
 * 因此绘制时不要用投影/光晕等半透明外溢效果，柔边会被采成噪点粒子。
 */

export interface DeviceArt {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

function makeCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  return { canvas, ctx };
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 线性渐变便捷封装 */
function linearFill(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  stops: Array<[number, string]>,
): CanvasGradient {
  const grad = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [offset, color] of stops) grad.addColorStop(offset, color);
  return grad;
}

/** 屏幕 内容 cover 适配：先 clip 圆角再等比铺满 */
function coverDraw(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const scale = Math.max(w / iw, h / ih);
  ctx.drawImage(img, x + (w - iw * scale) / 2, y + (h - ih * scale) / 2, iw * scale, ih * scale);
  ctx.restore();
}

/** 屏幕边缘暗角：让截图和机身衔接更自然 */
function screenVignette(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  const grad = linearFill(ctx, x, y, x, y + h, [
    [0, 'rgba(0,0,0,0.18)'],
    [0.12, 'rgba(0,0,0,0)'],
    [0.9, 'rgba(0,0,0,0)'],
    [1, 'rgba(0,0,0,0.22)'],
  ]);
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

/** 玻璃斜向高光：一条斜跨屏幕的浅白渐变，营造「开机反光」 */
function glassStreak(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  const grad = linearFill(ctx, x, y, x + w * 0.7, y + h, [
    [0, 'rgba(255,255,255,0.10)'],
    [0.3, 'rgba(255,255,255,0.03)'],
    [0.55, 'rgba(255,255,255,0)'],
  ]);
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function keyGrid(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rows: number,
  cols: number,
  keyColor: string,
): void {
  const gapX = 3;
  const gapY = 3;
  const kw = (w - gapX * (cols - 1)) / cols;
  const kh = (h - gapY * (rows - 1)) / rows;
  ctx.fillStyle = keyColor;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      ctx.fillRect(x + c * (kw + gapX), y + r * (kh + gapY), kw, kh);
    }
  }
}

export interface PhoneArtOptions {
  screenshot: HTMLImageElement;
}

/** 智能手机：钛灰机身 + 真实移动端 UI 截图 + 挖孔前摄 + 侧键 */
export function drawPhoneArt({ screenshot }: PhoneArtOptions): DeviceArt {
  const W = 460;
  const H = 960;
  const { canvas, ctx } = makeCanvas(W, H);

  // 机身
  roundRectPath(ctx, 16, 12, 428, 936, 62);
  ctx.fillStyle = linearFill(ctx, 16, 12, 444, 948, [
    [0, '#454c54'],
    [0.35, '#23282e'],
    [0.7, '#31373e'],
    [1, '#14181c'],
  ]);
  ctx.fill();
  roundRectPath(ctx, 17, 13, 426, 934, 61);
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 屏幕 + 真实 UI
  coverDraw(ctx, screenshot, 32, 28, 396, 904, 50);
  screenVignette(ctx, 32, 28, 396, 904, 50);
  glassStreak(ctx, 32, 28, 396, 904, 50);

  // 挖孔前摄
  ctx.beginPath();
  ctx.arc(W / 2, 56, 7, 0, Math.PI * 2);
  ctx.fillStyle = '#060a0c';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 侧键
  ctx.fillStyle = '#3a4148';
  ctx.fillRect(443, 190, 4, 64);
  ctx.fillRect(443, 270, 4, 40);
  ctx.fillRect(13, 220, 4, 56);

  return { canvas, width: W, height: H };
}

export interface LaptopArtOptions {
  screenshot: HTMLImageElement;
  /** windows = 石墨灰机身；mac = 银色铝金属机身（带菜单栏/Dock 叠加） */
  style: 'windows' | 'mac';
}

/** 笔记本：屏幕嵌真实桌面端 UI 截图，键盘/触控板按平台材质区分 */
export function drawLaptopArt({ screenshot, style }: LaptopArtOptions): DeviceArt {
  const W = 1140;
  const H = 780;
  const { canvas, ctx } = makeCanvas(W, H);
  const silver = style === 'mac';

  const lidX = 70;
  const lidY = 16;
  const lidW = 1000;
  const lidH = 640;
  const bezel = 16;

  // 屏幕内层（截图）先画，再压边框
  const scrX = lidX + bezel;
  const scrY = lidY + bezel;
  const scrW = lidW - bezel * 2;
  const scrH = lidH - bezel * 2;
  coverDraw(ctx, screenshot, scrX, scrY, scrW, scrH, 10);
  screenVignette(ctx, scrX, scrY, scrW, scrH, 10);
  glassStreak(ctx, scrX, scrY, scrW, scrH, 10);

  if (silver) {
    // macOS 感：浅色菜单栏 + 底部 Dock
    ctx.fillStyle = 'rgba(246,248,250,0.88)';
    ctx.fillRect(scrX, scrY, scrW, 22);
    ctx.fillStyle = 'rgba(30,36,42,0.55)';
    for (let i = 0; i < 5; i += 1) {
      ctx.beginPath();
      ctx.arc(scrX + 16 + i * 13, scrY + 11, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    const dockW = 320;
    roundRectPath(ctx, scrX + (scrW - dockW) / 2, scrY + scrH - 40, dockW, 32, 9);
    ctx.fillStyle = 'rgba(255,255,255,0.30)';
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    for (let i = 0; i < 8; i += 1) {
      roundRectPath(ctx, scrX + (scrW - dockW) / 2 + 12 + i * 38, scrY + scrH - 34, 22, 20, 5);
      ctx.fill();
    }
  } else {
    // Windows 感：底部任务栏（居中按钮排 + 右侧时钟条），中性配色不画商标
    ctx.fillStyle = 'rgba(8,12,14,0.78)';
    ctx.fillRect(scrX, scrY + scrH - 44, scrW, 44);
    ctx.fillStyle = 'rgba(210,235,230,0.75)';
    for (let i = 0; i < 6; i += 1) {
      roundRectPath(ctx, scrX + scrW / 2 - 96 + i * 34, scrY + scrH - 36, 20, 20, 4);
      ctx.fill();
    }
    roundRectPath(ctx, scrX + scrW - 130, scrY + scrH - 34, 106, 16, 8);
    ctx.fillStyle = 'rgba(210,235,230,0.35)';
    ctx.fill();
  }

  // 边框压在截图外圈
  roundRectPath(ctx, lidX, lidY, lidW, lidH, 22);
  ctx.strokeStyle = silver ? '#3f464d' : '#14181c';
  ctx.lineWidth = bezel * 2;
  ctx.stroke();

  // 转轴
  roundRectPath(ctx, lidX + 10, lidY + lidH, lidW - 20, 10, 5);
  ctx.fillStyle = silver ? '#8d949b' : '#191d22';
  ctx.fill();

  // 底座
  const deckY = lidY + lidH + 10;
  const deckH = H - deckY - 12;
  roundRectPath(ctx, 30, deckY, W - 60, deckH, 16);
  ctx.fillStyle = silver
    ? linearFill(ctx, 30, deckY, 30, deckY + deckH, [
        [0, '#c9ced3'],
        [0.5, '#a4abb2'],
        [1, '#d2d7db'],
      ])
    : linearFill(ctx, 30, deckY, 30, deckY + deckH, [
        [0, '#43494f'],
        [0.5, '#2b3036'],
        [1, '#3a4046'],
      ]);
  ctx.fill();

  // 键盘 + 触控板
  keyGrid(ctx, 200, deckY + 10, 740, deckH * 0.52, 4, 16, silver ? '#23282d' : '#171b1f');
  const padW = 200;
  roundRectPath(ctx, W / 2 - padW / 2, deckY + deckH * 0.52 + 18, padW, deckH - deckH * 0.52 - 26, 7);
  ctx.fillStyle = silver ? '#b4bac0' : '#33393f';
  ctx.fill();

  return { canvas, width: W, height: H };
}

export interface TvArtOptions {
  screenshot: HTMLImageElement;
}

/** 电视：窄边框大屏嵌真实直播/桌面 UI，中置底座 */
export function drawTvArt({ screenshot }: TvArtOptions): DeviceArt {
  const W = 1160;
  const H = 740;
  const { canvas, ctx } = makeCanvas(W, H);

  const panelX = 50;
  const panelY = 16;
  const panelW = 1060;
  const panelH = 620;
  const bezel = 14;

  // 屏幕
  const scrX = panelX + bezel;
  const scrY = panelY + bezel;
  const scrW = panelW - bezel * 2;
  const scrH = panelH - bezel * 2;
  coverDraw(ctx, screenshot, scrX, scrY, scrW, scrH, 8);
  screenVignette(ctx, scrX, scrY, scrW, scrH, 8);

  // 边框
  roundRectPath(ctx, panelX, panelY, panelW, panelH, 16);
  ctx.strokeStyle = '#0b0e11';
  ctx.lineWidth = bezel * 2;
  ctx.stroke();
  roundRectPath(ctx, panelX + 1, panelY + 1, panelW - 2, panelH - 2, 15);
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 电源指示灯
  ctx.beginPath();
  ctx.arc(panelX + panelW - 26, panelY + panelH - 12, 3, 0, Math.PI * 2);
  ctx.fillStyle = '#2dd4bf';
  ctx.fill();

  // 中置底座
  ctx.fillStyle = linearFill(ctx, 0, panelY + panelH, 0, panelY + panelH + 58, [
    [0, '#262c32'],
    [1, '#14181c'],
  ]);
  ctx.fillRect(W / 2 - 35, panelY + panelH, 70, 58);
  roundRectPath(ctx, W / 2 - 180, panelY + panelH + 56, 360, 22, 10);
  ctx.fillStyle = linearFill(ctx, 0, panelY + panelH + 56, 0, panelY + panelH + 78, [
    [0, '#31373d'],
    [1, '#181d21'],
  ]);
  ctx.fill();

  return { canvas, width: W, height: H };
}
