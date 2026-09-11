/**
 * 粒子形变形态素材
 *
 * 每个形状都在「100 单位见方、原点居中」的坐标系里绘制，范围约 -50..50。
 * 内部留空通过 `destination-out` 挖掉，形成清晰的轮廓线，粒子采样后边缘才会锐利。
 *
 * 只有实心块 + 留空轮廓的组合才能被采样成可辨认的粒子图形：
 * 整体覆盖率过高的素材（如实心方块）采样后会糊成一块，边缘点占比过低也撑不起轮廓。
 */

import { fillRoundRect, type MorphShape } from '@zplayer/shared/particle';

/** 以 destination-out 挖空内部，形成轮廓而不是实心块 */
function cut(ctx: CanvasRenderingContext2D, draw: () => void): void {
  const previous = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'destination-out';
  draw();
  ctx.globalCompositeOperation = previous;
}

function drawMobile(ctx: CanvasRenderingContext2D): void {
  fillRoundRect(ctx, -22, -45, 44, 90, 9);
  cut(ctx, () => fillRoundRect(ctx, -16.5, -38.5, 33, 77, 6));
  fillRoundRect(ctx, -9, 32, 18, 2.4, 1.2);
}

function drawWindowsDesktop(ctx: CanvasRenderingContext2D): void {
  fillRoundRect(ctx, -38, -35, 76, 54, 5);
  cut(ctx, () => fillRoundRect(ctx, -33, -30, 66, 44, 3));
  fillRoundRect(ctx, -17, -22, 13, 13, 1.6);
  fillRoundRect(ctx, 4, -22, 13, 13, 1.6);
  fillRoundRect(ctx, -17, -6, 13, 13, 1.6);
  fillRoundRect(ctx, 4, -6, 13, 13, 1.6);
  fillRoundRect(ctx, -33, 10, 66, 2.4, 1.2);
  fillRoundRect(ctx, -3.5, 19, 7, 10, 1.5);
  fillRoundRect(ctx, -17, 29, 34, 4, 2);
}

function drawMacDesktop(ctx: CanvasRenderingContext2D): void {
  fillRoundRect(ctx, -31, -38, 62, 44, 4.5);
  cut(ctx, () => fillRoundRect(ctx, -26.5, -33.5, 53, 35, 2.5));
  fillRoundRect(ctx, -6, -34.5, 12, 3.5, 1.4);

  ctx.beginPath();
  ctx.moveTo(-36, 6);
  ctx.lineTo(36, 6);
  ctx.lineTo(30, 13);
  ctx.lineTo(-30, 13);
  ctx.closePath();
  ctx.fill();
  cut(ctx, () => fillRoundRect(ctx, -8, 7, 16, 2.2, 1.1));
}

function drawTv(ctx: CanvasRenderingContext2D): void {
  fillRoundRect(ctx, -42, -28, 84, 48, 4);
  cut(ctx, () => fillRoundRect(ctx, -37.5, -23.5, 75, 39, 2.5));

  ctx.beginPath();
  ctx.moveTo(-6, -9);
  ctx.lineTo(9, -0.5);
  ctx.lineTo(-6, 8);
  ctx.closePath();
  ctx.fill();

  fillRoundRect(ctx, -18, 20, 5, 9, 1.5);
  fillRoundRect(ctx, 13, 20, 5, 9, 1.5);
  fillRoundRect(ctx, -25, 29, 50, 3.6, 1.8);
}

/**
 * 品牌播放标识：播放三角 + 右上/左下两个小方块。
 *
 * 几何直接由 public/favicon.svg 的 32 单位 viewBox 换算到 100 单位居中坐标系，与导航栏 logo 同源：
 *   (x, y) → ((x / 32 - 0.5) * 100, (y / 32 - 0.5) * 100)
 * 不含 favicon 的圆角底色方块 —— 那会得到一个覆盖率 80% 以上的实心块，采样后完全糊掉。
 */
function drawBrandMark(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(-18.1, -22.5);
  ctx.lineTo(23.4, 0);
  ctx.lineTo(-18.1, 22.5);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.rect(18.1, -24.1, 11.6, 6.9);
  ctx.rect(-29.7, 17.2, 11.6, 6.9);
  ctx.fill();
}

/** 四个平台图标形态，可直接传给 ParticleMorph.setShapes */
export const platformShapes: MorphShape[] = [
  { key: 'mobile', label: '移动端', source: { kind: 'draw', draw: drawMobile } },
  { key: 'windows', label: 'Windows 桌面端', source: { kind: 'draw', draw: drawWindowsDesktop } },
  { key: 'mac', label: 'macOS 桌面端', source: { kind: 'draw', draw: drawMacDesktop } },
  { key: 'tv', label: 'Android TV', source: { kind: 'draw', draw: drawTv } },
];

/** 落地页轮播序列：品牌标识 → 四端，与 i18n 的 morph.chips 顺序严格一一对应 */
export const brandShapes: MorphShape[] = [
  { key: 'brand', label: '品牌标识', source: { kind: 'draw', draw: drawBrandMark } },
  ...platformShapes,
];
