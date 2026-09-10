/**
 * 共享 2D 粒子特效（单 rAF 驱动，全部一次性动画）
 *
 * 四个入口，对应落地页粒子化方案的轻量场景：
 *   - revealSvgIcon     功能卡图标：散开 → 聚合成图标（滚动进入时一次）
 *   - revealScreenshot  截图墙：照片由彩色粒子聚合浮现（滚动进入时一次）
 *   - textDissolve      Hero 标题：粒子从标题里升腾消散（加载后一次）
 *   - burst             下载按钮点击：从按钮迸出一撮粒子
 *
 * 工程约束：
 *   - 全模块共用一个 rAF（无 job 时停表）；reduced-motion 一律 no-op，
 *     内容（图标/截图/标题）直接可见，动效只是锦上添花；
 *   - 采样：把目标（SVG/图片/文字）画到离屏画布上按网格取像素，
 *     每个被采到的像素就是一颗粒子的目标位置与颜色。
 */

const reduced = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Job {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  particles: Float32Array; // x, y, tx, ty, r, 每粒子 6 位：x,y,tx,ty,size,seed
  colors: Uint8Array; // 每粒子 3 位
  start: number;
  duration: number;
  hold: number;
  onDone?: () => void;
}

const jobs = new Set<Job>();
let raf = 0;

function loop(time: number): void {
  raf = 0;
  let alive = false;
  for (const job of jobs) {
    const t = time - job.start;
    if (t < 0) {
      alive = true;
      continue;
    }
    const p = Math.min(t / job.duration, 1);
    // easeOutCubic：快出缓收
    const e = 1 - Math.pow(1 - p, 3);
    const { ctx, particles, colors } = job;
    const w = job.canvas.width;
    const h = job.canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    const count = particles.length / 6;
    for (let i = 0; i < count; i += 1) {
      const o = i * 6;
      const seed = particles[o + 5];
      // 收束：从散开位置插值到目标位；hold 段之后整体淡出
      const x = particles[o] + (particles[o + 2] - particles[o]) * e;
      const y = particles[o + 1] + (particles[o + 3] - particles[o + 1]) * e;
      const size = particles[o + 4];
      const fade = p < 0.85 ? e : 1 - (p - 0.85) / 0.15;
      const c = i * 3;
      ctx.fillStyle = `rgba(${colors[c]},${colors[c + 1]},${colors[c + 2]},${(0.9 * e + 0.1) * fade})`;
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      ctx.fill();
      void seed;
    }
    if (p < 1) {
      alive = true;
    } else {
      jobs.delete(job);
      job.canvas.remove();
      job.onDone?.();
    }
  }
  if (alive) raf = requestAnimationFrame(loop);
}

function submit(job: Job): void {
  jobs.add(job);
  if (!raf) raf = requestAnimationFrame(loop);
}

function makeOverlay(host: HTMLElement, width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  scale: number;
} {
  // 覆盖层以宿主为定位基准：宿主是 static 时先立起 relative
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  host.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.scale(dpr, dpr);
  return { canvas, ctx, scale: dpr };
}

/** 把 SVG 序列化成位图（用于离屏采样） */
function svgToImage(svg: SVGElement, renderWidth: number): Promise<HTMLImageElement> {
  const clone = svg.cloneNode(true) as SVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const vb = clone.getAttribute('viewBox') ?? '0 0 24 24';
  const [, , vbw, vbh] = vb.split(/\s+/).map(Number);
  const renderHeight = Math.round((renderWidth * vbh) / (vbw || 24));
  const html = new XMLSerializer().serializeToString(clone);
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(html)}`;
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('svg decode failed'));
    void renderHeight;
  });
}

interface SamplePoint {
  x: number;
  y: number;
  color: [number, number, number];
}

/** 离屏采样：按网格取不透明像素的位置与颜色，超出 maxCount 时等距抽稀 */
function samplePoints(source: CanvasImageSource, w: number, h: number, maxCount: number): SamplePoint[] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(source, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const points: SamplePoint[] = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 90) continue;
      points.push({ x, y, color: [data[i], data[i + 1], data[i + 2]] });
    }
  }
  if (points.length <= maxCount) return points;
  const stride = points.length / maxCount;
  const picked: SamplePoint[] = [];
  for (let k = 0; k < maxCount; k += 1) picked.push(points[Math.floor(k * stride)]);
  return picked;
}

/**
 * 功能卡图标聚合：粒子从图标四周散点收束成图标本身。
 * host 是图标容器（.feature-icon），动画期间隐藏原 SVG、结束时恢复。
 */
export async function revealSvgIcon(host: HTMLElement, svg: SVGElement, color: string): Promise<void> {
  if (reduced() || host.dataset.revealed === 'true') return;
  host.dataset.revealed = 'true';
  const rect = host.getBoundingClientRect();
  if (rect.width < 8) return;

  let source: HTMLImageElement;
  try {
    source = await svgToImage(svg, 96);
  } catch {
    return;
  }

  const points = samplePoints(source, 96, 96, 320);
  if (!points.length) return;

  svg.style.opacity = '0';
  const { canvas, ctx } = makeOverlay(host, rect.width, rect.height);
  // data-url 里的 SVG 无法继承站点配色（currentColor 会渲染成黑），
  // 粒子颜色直接取站点为该卡片定义的图标色，只做明度抖动
  const rgb = color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [13, 148, 136];
  const count = points.length;
  const particles = new Float32Array(count * 6);
  const colors = new Uint8Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const o = i * 6;
    const target = points[i];
    const tx = (target.x / 96) * rect.width;
    const ty = (target.y / 96) * rect.width;
    const angle = Math.random() * Math.PI * 2;
    const dist = rect.width * (0.5 + Math.random() * 0.55);
    particles[o] = tx + Math.cos(angle) * dist;
    particles[o + 1] = ty + Math.sin(angle) * dist;
    particles[o + 2] = tx;
    particles[o + 3] = ty;
    particles[o + 4] = 1 + Math.random() * 1.2;
    particles[o + 5] = Math.random() * 120;
    const tint = 0.75 + Math.random() * 0.25;
    colors[i * 3] = Math.min(255, Math.round(rgb[0] * tint));
    colors[i * 3 + 1] = Math.min(255, Math.round(rgb[1] * tint));
    colors[i * 3 + 2] = Math.min(255, Math.round(rgb[2] * tint));
  }
  const job: Job = { canvas, ctx, particles, colors, start: performance.now() + 60, duration: 750, hold: 0 };
  job.onDone = () => {
    svg.style.opacity = '';
  };
  submit(job);
}

/**
 * 截图聚合浮现：图片以自身像素颜色的粒子从四周收束成原图。
 * host 是截图容器（.screenshot-frame），img 会被短暂隐藏、结束时淡入。
 */
export function revealScreenshot(frame: HTMLElement, img: HTMLImageElement): void {
  if (reduced() || frame.dataset.revealed === 'true') return;
  frame.dataset.revealed = 'true';
  const rect = frame.getBoundingClientRect();
  if (rect.width < 60 || !img.naturalWidth) return;

  const sampleW = 132;
  const sampleH = Math.max(1, Math.round((sampleW * img.naturalHeight) / img.naturalWidth));
  const canvas2d = document.createElement('canvas');
  canvas2d.width = sampleW;
  canvas2d.height = sampleH;
  const sctx = canvas2d.getContext('2d', { willReadFrequently: true });
  if (!sctx) return;
  sctx.drawImage(img, 0, 0, sampleW, sampleH);
  const points = samplePoints(canvas2d, sampleW, sampleH, 2600);
  if (points.length < 200) return;

  img.style.opacity = '0';
  const { canvas, ctx } = makeOverlay(frame, rect.width, rect.height);
  const sx = rect.width / sampleW;
  const sy = rect.height / sampleH;
  const count = points.length;
  const particles = new Float32Array(count * 6);
  const colors = new Uint8Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const o = i * 6;
    const target = points[i];
    const tx = target.x * sx;
    const ty = target.y * sy;
    const angle = Math.random() * Math.PI * 2;
    const dist = rect.width * (0.2 + Math.random() * 0.5);
    particles[o] = tx + Math.cos(angle) * dist;
    particles[o + 1] = ty + Math.sin(angle) * dist;
    particles[o + 2] = tx;
    particles[o + 3] = ty;
    particles[o + 4] = 0.9 + Math.random() * 1.1;
    particles[o + 5] = Math.random() * 120;
    colors[i * 3] = target.color[0];
    colors[i * 3 + 1] = target.color[1];
    colors[i * 3 + 2] = target.color[2];
  }
  const job: Job = { canvas, ctx, particles, colors, start: performance.now() + 40, duration: 950, hold: 0 };
  job.onDone = () => {
    img.style.opacity = '';
    img.style.transition = 'opacity 240ms ease';
  };
  submit(job);
}

/** 下载按钮点击：从点击点迸出一撮品牌色粒子 */
export function burst(x: number, y: number, color: string): void {
  if (reduced()) return;
  const canvas = document.createElement('canvas');
  const W = 260;
  const H = 260;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.cssText = `position:fixed;left:${x - W / 2}px;top:${y - H / 2}px;width:${W}px;height:${H}px;pointer-events:none;z-index:9999;`;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }
  ctx.scale(dpr, dpr);
  const rgb = color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [45, 212, 191];
  const particles = Array.from({ length: 26 }, () => {
    const angle = Math.random() * Math.PI * 2;
    const speed = 60 + Math.random() * 130;
    return {
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 40,
      size: 1 + Math.random() * 1.8,
      color: rgb,
      life: 0.45 + Math.random() * 0.3,
    };
  });
  const start = performance.now();
  const step = (time: number): void => {
    const t = (time - start) / 1000;
    ctx.clearRect(0, 0, W, H);
    let alive = false;
    for (const p of particles) {
      if (t > p.life) continue;
      alive = true;
      const alpha = 1 - t / p.life;
      const px = W / 2 + p.vx * t;
      const py = H / 2 + p.vy * t + 120 * t * t; // 加一点重力
      ctx.globalAlpha = alpha;
      ctx.fillStyle = `rgb(${p.color[0]},${p.color[1]},${p.color[2]})`;
      ctx.beginPath();
      ctx.arc(px, py, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (alive) {
      requestAnimationFrame(step);
    } else {
      canvas.remove();
    }
  };
  requestAnimationFrame(step);
}

/**
 * Hero 标题消散：粒子从标题文字中升腾消散（标题本身从头到尾可见，不影响 LCP）。
 * 文字像素按计算样式采样（需在 document.fonts.ready 之后调用）。
 */
export function textDissolve(el: HTMLElement, duration = 1400): void {
  if (reduced() || el.dataset.dissolved === 'true') return;
  el.dataset.dissolved = 'true';
  const rect = el.getBoundingClientRect();
  if (rect.width < 40) return;

  const style = getComputedStyle(el);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const off = document.createElement('canvas');
  off.width = Math.round(rect.width * dpr);
  off.height = Math.round(rect.height * dpr);
  const octx = off.getContext('2d', { willReadFrequently: true });
  if (!octx) return;
  octx.scale(dpr, dpr);
  octx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  octx.fillStyle = '#fff';
  octx.textBaseline = 'top';
  octx.fillText(el.textContent ?? '', 0, parseFloat(style.paddingTop) || 0);

  const points = samplePoints(off, Math.round(rect.width), Math.round(rect.height), 2200);
  if (points.length < 120) return;

  const { canvas, ctx } = makeOverlay(el.parentElement ?? el, rect.width, rect.height);
  canvas.style.left = `${rect.left - (el.parentElement?.getBoundingClientRect().left ?? 0)}px`;
  canvas.style.top = `${rect.top - (el.parentElement?.getBoundingClientRect().top ?? 0)}px`;
  canvas.style.inset = 'auto';
  const count = points.length;
  const particles = new Float32Array(count * 6);
  const colors = new Uint8Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const o = i * 6;
    const target = points[i];
    particles[o] = target.x;
    particles[o + 1] = target.y;
    particles[o + 2] = target.x + (Math.random() - 0.5) * 46;
    particles[o + 3] = target.y - 24 - Math.random() * 56;
    particles[o + 4] = 0.8 + Math.random() * 1.4;
    particles[o + 5] = Math.random() * 120;
    const bright = 150 + Math.floor(Math.random() * 90);
    colors[i * 3] = Math.round(bright * 0.2);
    colors[i * 3 + 1] = Math.round(bright * 0.95);
    colors[i * 3 + 2] = Math.round(bright * 0.85);
  }
  // dissolve 语义：粒子从文字位（start=目标位）升腾离开——把方向反过来复用收束插值
  for (let i = 0; i < count; i += 1) {
    const o = i * 6;
    const sx = particles[o + 2];
    const sy = particles[o + 3];
    particles[o + 2] = particles[o];
    particles[o + 3] = particles[o + 1];
    particles[o] = sx;
    particles[o + 1] = sy;
  }
  submit({ canvas, ctx, particles, colors, start: performance.now(), duration, hold: 0 });
}
