/**
 * Hero 氛围萤火层：全页第一个「氛围级」粒子场景
 *
 * 设计约束（落地页粒子化方案）：
 *   - 低密度（面积/4500，180~620 颗）、低透明度（alpha ≤ 0.5）、慢漂移，
 *     只负责把首屏深色背景「点亮」，绝不与标题/CTA 争夺注意力；
 *   - 鼠标掠过有轻微排斥（半径 110px），给首屏「活」的感觉；
 *   - reduced-motion → 只画一帧静止萤火；hero 离开视口 / 页面隐藏 → 暂停；
 *   - 向 particle-scenes 注册（weight=ambient），超预算时最先被挂起。
 */

import { registerParticleScene } from './particle-scenes';

const TAU = Math.PI * 2;

/** 品牌青三档：Hero 是浅色背景，粒子用 source-over 铺「青色浮尘」而非加色泛光 */
const COLORS: Array<[number, number, number]> = [
  [13, 148, 136],
  [45, 212, 191],
  [94, 234, 212],
  [110, 231, 214],
];

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  speed: number;
  sprite: number;
}

function makeSprite(color: [number, number, number], dpr: number): HTMLCanvasElement {
  const size = Math.round(48 * dpr);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, `rgba(${color[0]},${color[1]},${color[2]},1)`);
  grad.addColorStop(0.35, `rgba(${color[0]},${color[1]},${color[2]},0.55)`);
  grad.addColorStop(1, `rgba(${color[0]},${color[1]},${color[2]},0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

export function mountHeroAmbient(container: HTMLElement): void {
  if (!container.querySelector || container.dataset.ambientBound === 'true') return;
  container.dataset.ambientBound = 'true';

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  /*
   * 行内样式钉死画布：运行时创建的元素没有 Astro scoped 样式的 cid 属性，
   * 组件里的 scoped CSS 匹配不上它——canvas 会以属性尺寸参与布局，
   * 「量容器高 → 设画布高 → 容器被撑高」无限增长，把 hero 撑到上万 px。
   */
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  container.prepend(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let motes: Mote[] = [];
  let sprites: HTMLCanvasElement[] = [];
  let visible = true;
  let running = false;
  let raf = 0;
  let lastTime = 0;

  const pointer = { x: -1e5, y: -1e5 };

  const scatter = (): void => {
    const count = Math.round(Math.min(280, Math.max(160, (width * height) / 9000)));
    motes = Array.from({ length: count }, () => {
      const roll = Math.random();
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 12,
        vy: (Math.random() - 0.5) * 8 - 4,
        size: 1.6 + Math.random() * 3.4,
        alpha: 0.10 + Math.random() * 0.22,
        phase: Math.random() * TAU,
        speed: 0.00018 + Math.random() * 0.00022,
        sprite: roll < 0.45 ? 0 : roll < 0.75 ? 1 : roll < 0.93 ? 2 : 3,
      };
    });
  };

  const applySize = (): void => {
    const rect = container.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    /*
     * 2D 画布在软光栅（远程桌面/无硬显）机器上很贵：
     * dpr 锁 1 + 密度上限 + 30fps 帧率上限（见 frame），否则整条主线程被拖垮。
     */
    dpr = 1;
    width = Math.round(rect.width);
    height = Math.round(rect.height);
    canvas.width = width;
    canvas.height = height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    scatter();
  };

  const draw = (time: number, dt: number): void => {
    ctx.clearRect(0, 0, width, height);
    // 浅色背景：正常合成 + 低透明度，加色混合在浅底上会不可见
    for (const mote of motes) {
      // 慢漂移 + 正弦横向摆动
      mote.x += (mote.vx + Math.cos(time * mote.speed * 3 + mote.phase) * 6) * dt;
      mote.y += mote.vy * dt;
      // 环绕：飘出边界就从对侧回来
      if (mote.y < -8) mote.y = height + 8;
      if (mote.y > height + 8) mote.y = -8;
      if (mote.x < -8) mote.x = width + 8;
      if (mote.x > width + 8) mote.x = -8;

      // 指针排斥：轻推不猛推
      const dx = mote.x - pointer.x;
      const dy = mote.y - pointer.y;
      const dist2 = dx * dx + dy * dy;
      if (dist2 < 12100 && dist2 > 0.01) {
        const dist = Math.sqrt(dist2);
        const strength = (1 - dist / 110) * 16;
        mote.x += (dx / dist) * strength * dt * 6;
        mote.y += (dy / dist) * strength * dt * 6;
      }

      // 呼吸明暗
      const twinkle = 0.75 + Math.sin(time * mote.speed * 9 + mote.phase) * 0.25;
      ctx.globalAlpha = mote.alpha * twinkle;
      const sprite = sprites[mote.sprite];
      ctx.drawImage(sprite, mote.x - mote.size, mote.y - mote.size, mote.size * 2, mote.size * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };

  const frame = (time: number): void => {
    raf = 0;
    if (!visible || document.hidden) return;
    // 30fps 上限：氛围层不需要满帧率，软光栅机器上这是主线程的生命线
    if (lastTime && time - lastTime < 30) {
      raf = requestAnimationFrame(frame);
      return;
    }
    const dt = lastTime ? Math.min((time - lastTime) / 1000, 0.05) : 0.016;
    lastTime = time;
    draw(time, dt);
    raf = requestAnimationFrame(frame);
  };

  const wake = (): void => {
    if (raf || !running || !visible || document.hidden) return;
    lastTime = 0;
    raf = requestAnimationFrame(frame);
  };

  // 初始：一次性的静态铺场（reduced-motion 下这就是最终形态）
  const staticPaint = (): void => {
    sprites = COLORS.map((color) => makeSprite(color, Math.min(window.devicePixelRatio || 1, 2)));
    applySize();
    draw(0, 0);
  };
  staticPaint();

  const resizeObserver = 'ResizeObserver' in window ? new ResizeObserver(staticPaint) : null;
  resizeObserver?.observe(container);

  const io = 'IntersectionObserver' in window
    ? new IntersectionObserver(
        (entries) => {
          visible = entries[0]?.isIntersecting ?? true;
          if (visible) wake();
          else if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
          }
        },
        { threshold: 0.02 },
      )
    : null;
  io?.observe(container);

  const onVisibility = (): void => wake();
  document.addEventListener('visibilitychange', onVisibility);

  const onPointerMove = (event: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = event.clientX - rect.left;
    pointer.y = event.clientY - rect.top;
  };
  const onPointerLeave = (): void => {
    pointer.x = -1e5;
    pointer.y = -1e5;
  };
  container.addEventListener('pointermove', onPointerMove, { passive: true });
  container.addEventListener('pointerleave', onPointerLeave, { passive: true });

  const unregister = registerParticleScene({
    id: 'hero-ambient',
    weight: 'ambient',
    pause: () => {
      running = false;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    },
    resume: () => {
      running = true;
      wake();
    },
  });
  running = true;

  // reduced-motion：永远停在静态帧
  const onMotionChange = (): void => {
    if (reduced.matches) {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      draw(performance.now(), 0);
    } else {
      wake();
    }
  };
  reduced.addEventListener?.('change', onMotionChange);

  // 供卸载使用（落地页常驻，实际不会触发）
  void unregister;
}
