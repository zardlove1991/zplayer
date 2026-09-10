/**
 * 粒子图片形变引擎（Canvas 2D，零依赖）
 *
 * 实现路径：素材 → 离屏像素采样 → 边缘/内部分类 → Morton 排序 → 错峰弧线形变 → 合并批量绘制。
 * 相比原始参考实现（ctmoai.com）的改动：
 *   1. 混合模式由加色 `lighter` 改为 `source-over`，适配浅色底；
 *   2. 采样支持 alpha 通道优先、背景色差兜底，并可选叠加背景色差门槛；
 *   3. 新增按前景包围盒自动裁剪归一化，任意尺寸素材都能铺满舞台；
 *   4. 采样点加入确定性抖动，消除 Morton 排序 + 等距采样产生的规则条纹；
 *   5. 全量 TypeScript 类型化，实例可销毁，事件与观察器集中管理。
 */

export type RGB = [number, number, number];

/** 绘制型素材：在 100 单位见方的居中坐标系里画形状（原点为中心，范围约 -50..50） */
export type DrawShapeFn = (ctx: CanvasRenderingContext2D) => void;

export type ShapeSource =
  | { kind: 'draw'; draw: DrawShapeFn }
  | { kind: 'image'; image: CanvasImageSource; width: number; height: number };

/** 前景判定方式：auto = 有透明通道用 alpha，否则用背景色差 */
export type ForegroundMode = 'auto' | 'alpha' | 'color-distance';

export interface SampleOptions {
  /** 目标粒子数 */
  count: number;
  /** 前景判定方式，默认 auto */
  mode?: ForegroundMode;
  /** 背景色差门槛（color-distance 模式），默认 90 */
  bgThreshold?: number;
  /**
   * 叠加的背景色差门槛：设值后要求像素同时远离背景色，用于从插画里提取亮部主体，默认关闭。
   *
   * 注意取值语义：若素材四角是透明的，取到的「背景色」就是 (0,0,0)，
   * 此时色差等价于三通道亮度和（0–765），门槛会非常宽松。
   * 实测某 256px 插画图标：110 糊成一团且满屏噪点，300 轮廓清晰，420 主体开始溶解。
   */
  bgGate?: number | null;
  /**
   * 噪点清理：丢弃面积小于该值的独立连通块（单位=采样画布像素），默认 0（关闭）。
   *
   * 亮部提取会在主体四周留下孤立碎点，这些碎点还会把前景包围盒撑大、导致主体被缩小。
   * 矢量绘制的形态无需开启；插画类素材建议 30–80（256 采样画布下）。
   */
  minBlob?: number;
  /**
   * 改用梯度（亮度中心差分）判定前景，取值是**绝对幅值**阈值，默认关闭。
   *
   * 与色差模式互斥。带线稿的插画用这个模式得到的是「线条」而不是「色块」，
   * 观感更接近矢量轮廓；但实心标志类素材不要开，它会把整块面留空。
   * 参考值（256 采样画布）：41 只剩主线，26 兼顾五官与字样，20 开始进噪点。
   *
   * 注意阈值只能和 `size`、`edgeRatio` **一起**调：观感上「发稀发虚」通常不是阈值太高，
   * 而是边缘像素数超过了粒子预算被抽样抽掉了，调阈值治不了。详见 `edgeRatio` 的说明。
   */
  edgeThreshold?: number | null;
  /**
   * 边缘点配额比例，默认 0.38。
   *
   * **梯度（`edgeThreshold`）模式下必须设为 1**，否则线条会断成虚线：
   * 该模式下「内部点」并不是待填充的实心区域，只是笔画较粗的地方，
   * 按 0.38 分走 62% 的粒子等于让轮廓只剩不到四成的粒子去铺，
   * 边缘像素被 Morton 等距抽样抽掉大半，洞就出现在线条上（脸部最先垮）。
   *
   * 设为 1 时 `edgeTotal` 会被 `Math.min(edges.length, count)` 钳住，
   * 即「边缘像素够多就全铺，不够就把粒子全给它」，不会浪费配额。
   * 此时线条是否连续只取决于 `size` 解析出的边缘像素数是否 ≤ 粒子数。
   */
  edgeRatio?: number;
  /**
   * 离屏采样画布边长，默认 256。
   *
   * 不是「越大越清晰」：粒子数固定时，画布越大解析出的边缘像素越多，
   * 每个像素分到的粒子越少，线条反而越容易断。插画类素材要按粒子预算反推
   * （见 `portrait-shape.ts` 的 `portraitSample()`），实测选错一档就退化成虚线。
   */
  size?: number;
  /**
   * 采样抖动比例（相对采样间距），默认 1.0。
   *
   * 抖动幅度必须随 stride 缩放：固定的像素抖动在密集区域（如实心色块）远小于栅格间距，
   * 根本打散不了 Morton 排序 + 等距采样形成的对角条纹。
   * 取值实测（品牌标识内部 5 倍放大）：0 = 明显行列栅格，0.45 = 仍有残留，1.0 = 无可见栅格，
   * 1.8 = 开始结块并出现空隙。1.0 即「每个采样格内均匀随机取一点」，与分层采样的理论最优一致。
   */
  jitter?: number;
  /**
   * 怠速漂移倍率（仅 GPU 引擎消费，Canvas 2D 引擎忽略），默认 1。
   *
   * 线稿形态的清晰度对恒定漂移极其敏感：±2px 的持续游动足以把 2px 宽的笔画糊成虚线。
   * 人像这类线稿形态应压到 0.2 左右；实心图标保持 1 保留「活」的感觉。
   */
  driftScale?: number;
  /**
   * 照片类素材：跳过前景判定，整张图（alpha > 40 的像素）都是采样对象，默认关闭。
   *
   * 真实照片没有可分离的背景（主体与背景在色差/梯度上都没有边界），
   * 色差与梯度模式都会把画面吃掉大半；要 1:1 还原照片就只能全采样，
   * 让「点阵照片」本身成为形态。
   */
  fullFrame?: boolean;
  /**
   * 粒子颜色来源（仅 GPU 引擎消费），默认 'palette'。
   *
   * 'vertex' = 逐粒子携带素材本色（buildPointCloud 采到的 RGB），
   * 用于照片等需要色彩还原的形态；'palette' = 按明度在双色带间映射。
   */
  colorMode?: 'palette' | 'vertex';
  /**
   * 明度反转（仅 GPU 引擎 palette 模式消费），默认 false。
   *
   * 高调素材（白底人像等）直接映射会整片落在最亮端，加色混合下过曝成白；
   * 反转后亮部落 colorA（深）、暗部落 colorB（亮），在深底上呈 duotone 版画观感。
   */
  lumaInvert?: boolean;
  /**
   * 点径缩放（仅 GPU 引擎消费），默认 1。
   *
   * 满覆盖形态（照片/图标原色）需要「大点径铺满色面」：覆盖率 ≈ 粒子数 × 点面积 ÷ 形态面积，
   * 点径小于点距时深底会从缝隙透出来压暗整幅。线稿形态则相反，要细点径保笔画锐利。
   * 引擎基准点径（dotRadius）不变，按形态乘此系数。
   */
  dotScale?: number;
}

export interface MorphShape {
  key: string;
  label: string;
  source: ShapeSource;
  /** 按形态覆盖采样参数（count 始终取引擎当前值） */
  sample?: Omit<SampleOptions, 'count'>;
}

export interface ParticleMorphOptions {
  /** 粒子数，默认按设备取 1600（移动）/ 4200（桌面） */
  count?: number;
  /** 单次形变时长（毫秒），默认 1500 */
  transitionMs?: number;
  /** 形变完成后的停留时长（毫秒），默认 2600 */
  holdMs?: number;
  /** 是否自动轮播，默认 true */
  autoRotate?: boolean;
  /** 三段色带，默认品牌 teal */
  palette?: [RGB, RGB, RGB];
  /** 三段色带对应的透明度 */
  bandAlpha?: [number, number, number];
  /**
   * 形变结束时色带的压暗比例，默认 0.35（即静止态亮度是形变起始时的 65%）。
   *
   * 这是「亮 → 沉」的收束效果：形变过程中粒子更亮，落位后安静下来。
   * 该幅度是照浅色底调的；深色底上静止态才是访客看到的主要状态，
   * 压暗 35% 会让人像这类线稿形态明显发闷，此时应调小（或设 0 保持恒亮）。
   */
  paletteDim?: number;
  /**
   * 加色混合：粒子之间用 `lighter` 叠加而不是覆盖。
   *
   * 深色底上这是把「涂上去的青色」变成「发光点」的关键一步 ——
   * 重叠处会自然叠亮，密集区域自己就成了光核，不需要真的做泛光后处理。
   */
  additive?: boolean;
  /**
   * 逐粒子尺寸分层强度，默认 0（全部同径）。
   *
   * 同径点阵看起来是「模板」，给每个粒子一个随机的点径后立刻有颗粒和纵深。
   * 实现上是按随机档位分组、每档一次 fill（不是每粒子一次），
   * 代价是多几次 fill 调用，与粒子数无关。
   * 取 1 时最小档 ≈ 0.62×、最大档 ≈ 1.55×基础点径。
   */
  sizeSpread?: number;
  /** 辉光层强度倍数，默认 1；配合 additive 调大即可得到柔光晕 */
  glowStrength?: number;
  /** 辉光层透明度 */
  glowAlpha?: number;
  /** 粒子半径（CSS 像素），默认按设备取 0.75 / 0.85 */
  dotRadius?: number;
  /** 指针排斥强度（CSS 像素），默认按设备取 30 / 64 */
  pointerPush?: number;
  /** 设备像素比上限，默认按设备取 1.25 / 1.5 */
  maxPixelRatio?: number;
  onShapeChange?: (shape: MorphShape, index: number) => void;
  onDegrade?: (averageFrameMs: number) => void;
  onStats?: (stats: MorphStats) => void;
}

export interface MorphStats {
  fps: number;
  count: number;
  /** 每帧 fill 调用次数（3 条色带 + 1 层辉光，空色带不计） */
  fills: number;
  mode: 'running' | 'paused' | 'static' | 'degraded';
}

const TAU = Math.PI * 2;
const DEFAULT_SAMPLE_SIZE = 256;
/** 性能降级时绘制步进：每隔一个粒子绘制一次 */
const DEGRADED_DRAW_STEP = 2;

/** 逐粒子尺寸的档位数与各档倍率（配合 sizeSpread 使用） */
const SIZE_LEVELS = 4;
const SIZE_MULTIPLIERS = [0.62, 0.95, 1.35, 1.95];

/** 确定性伪随机：同一 seed 永远得到同一结果，保证逐帧轨迹稳定且可复现 */
function hash(seed: number): number {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Morton（Z-order）编码：让空间相邻的采样点在数组里也相邻 */
function morton(x: number, y: number): number {
  let code = 0;
  for (let i = 0; i < 8; i += 1) {
    code |= ((x >> i) & 1) << (2 * i);
    code |= ((y >> i) & 1) << (2 * i + 1);
  }
  return code;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/** 圆角矩形便捷绘制：供 DrawShapeFn 使用，省去各处重复写路径 */
export function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fill();
}

function createCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

/** 把素材绘制到离屏采样画布：图片按 contain 居中，绘制型素材按 100 单位盒缩放 */
function renderSource(source: ShapeSource, size: number): HTMLCanvasElement {
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  if (source.kind === 'draw') {
    ctx.save();
    ctx.translate(size / 2, size / 2);
    const scale = (size * 0.82) / 100;
    ctx.scale(scale, scale);
    ctx.fillStyle = '#000';
    source.draw(ctx);
    ctx.restore();
    return canvas;
  }

  const inner = size * 0.9;
  const ratio = Math.min(inner / source.width, inner / source.height);
  const w = Math.max(1, Math.round(source.width * ratio));
  const h = Math.max(1, Math.round(source.height * ratio));
  ctx.drawImage(source.image, (size - w) / 2, (size - h) / 2, w, h);
  return canvas;
}

interface MaskResult {
  foreground: Uint8Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 8 连通邻域偏移 */
const BLOB_DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const BLOB_DY = [-1, -1, -1, 0, 0, 1, 1, 1];

/**
 * 丢弃面积小于 minBlob 的独立连通块（8 连通），用于清掉插画亮部提取留下的孤立碎点。
 *
 * 这些碎点不只是难看：归一化前算包围盒时，一个飘在远处的亮点就能把包围盒撑大，
 * 导致真正的主体被缩得很小。所以清理必须发生在包围盒统计之前。
 */
function removeSmallBlobs(foreground: Uint8Array, size: number, minBlob: number): void {
  const total = size * size;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const members = new Int32Array(total);

  for (let start = 0; start < total; start += 1) {
    if (!foreground[start] || visited[start]) continue;

    let head = 0;
    let tail = 0;
    let count = 0;
    queue[tail++] = start;
    visited[start] = 1;

    while (head < tail) {
      const pixel = queue[head++];
      members[count++] = pixel;
      const px = pixel % size;
      const py = (pixel - px) / size;

      for (let n = 0; n < 8; n += 1) {
        const nx = px + BLOB_DX[n];
        const ny = py + BLOB_DY[n];
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const next = ny * size + nx;
        if (!foreground[next] || visited[next]) continue;
        visited[next] = 1;
        queue[tail++] = next;
      }
    }

    if (count < minBlob) {
      for (let i = 0; i < count; i += 1) foreground[members[i]] = 0;
    }
  }
}

/** 逐像素判定前景 → 可选清理碎点 → 统计前景包围盒 */
function buildMask(canvas: HTMLCanvasElement, options: SampleOptions): MaskResult | null {
  const size = canvas.width;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const data = ctx.getImageData(0, 0, size, size).data;

  // 照片模式：整图采样，不做任何前景判定（照片的背景就是画面的一部分）
  // fullFrame 下 alpha 仍要 > 40：contain 铺图的信箱区是透明的，不能落粒子
  let foreground: Uint8Array;
  if (options.fullFrame) {
    foreground = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i += 1) {
      if (data[i * 4 + 3] > 40) foreground[i] = 1;
    }
  } else {
    // 梯度模式与色差模式互斥：前者找「线条」，后者找「色块」，面向的是完全不同的素材
    const edgeThreshold = options.edgeThreshold ?? null;
    foreground =
      edgeThreshold !== null
        ? maskFromGradient(data, size, edgeThreshold)
        : maskFromColor(data, size, options);
  }

  // 碎点清理必须早于包围盒统计：一个飘在远处的亮点就能把包围盒撑到画布边缘，主体反被缩小
  const minBlob = options.minBlob ?? 0;
  if (minBlob > 0) removeSmallBlobs(foreground, size, minBlob);

  let minX = size;
  let minY = size;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!foreground[y * size + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < 0) return null;
  return { foreground, minX, minY, maxX, maxY };
}

/**
 * 色块式前景：alpha 优先，无透明通道时退回背景色差。
 * 适合实心标志与矢量图形，结果是成片填满的区域；用在带明暗的插画上会糊成实心剪影。
 */
function maskFromColor(data: Uint8ClampedArray, size: number, options: SampleOptions): Uint8Array {
  const total = size * size;
  const foreground = new Uint8Array(total);

  const mode = options.mode ?? 'auto';
  let useAlpha = mode === 'alpha';
  if (mode === 'auto') {
    let transparentHits = 0;
    for (let i = 3; i < data.length; i += 4 * 29) {
      if (data[i] < 240) transparentHits += 1;
    }
    useAlpha = transparentHits > 6;
  }

  const bgThreshold = options.bgThreshold ?? 90;
  const bgGate = options.bgGate ?? null;

  let bgR = 255;
  let bgG = 255;
  let bgB = 255;
  if (!useAlpha || bgGate !== null) {
    const corners = [0, size - 1, (size - 1) * size, total - 1];
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (const corner of corners) {
      const index = corner * 4;
      sumR += data[index];
      sumG += data[index + 1];
      sumB += data[index + 2];
    }
    bgR = sumR / corners.length;
    bgG = sumG / corners.length;
    bgB = sumB / corners.length;
  }

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const pixel = y * size + x;
      const index = pixel * 4;
      const distance =
        Math.abs(data[index] - bgR) + Math.abs(data[index + 1] - bgG) + Math.abs(data[index + 2] - bgB);

      let on: boolean;
      if (useAlpha && bgGate === null) {
        on = data[index + 3] > 40;
      } else {
        const alphaOk = data[index + 3] > 40;
        const gate = bgGate ?? bgThreshold;
        on = alphaOk && distance > gate;
      }
      if (on) foreground[pixel] = 1;
    }
  }

  return foreground;
}

/**
 * 线条式前景：取亮度场的中心差分梯度幅值，超过阈值即为前景。
 *
 * 面向带线稿的插画：色块模式会把亮部糊成一整块实心剪影，
 * 梯度模式只留下轮廓、五官与衣物褶皱，观感与矢量图标的轮廓是同一套语言。
 * 阈值是**绝对幅值**而非分位（分位要全量排序，且不同素材间不可预测）。
 * 实测某 256px 插画：41 只剩主线，26 兼顾五官与字样，20 开始进噪点。
 */
function maskFromGradient(data: Uint8ClampedArray, size: number, threshold: number): Uint8Array {
  const total = size * size;
  const luma = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    const index = i * 4;
    luma[i] = 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
  }

  const foreground = new Uint8Array(total);
  const limit = threshold * threshold;
  // 最外圈没有完整邻居，直接留空（采样画布边缘本来也只会是背景）
  for (let y = 1; y < size - 1; y += 1) {
    for (let x = 1; x < size - 1; x += 1) {
      const pixel = y * size + x;
      if (data[pixel * 4 + 3] <= 40) continue;
      const gx = luma[pixel + 1] - luma[pixel - 1];
      const gy = luma[pixel + size] - luma[pixel - size];
      if (gx * gx + gy * gy > limit) foreground[pixel] = 1;
    }
  }
  return foreground;
}

/**
 * 把前景掩码转换成归一化粒子坐标（-1..1）。
 * 边缘点（2px 外有非前景邻居）优先占配额，保证轮廓清晰；
 * 两组各自按 Morton 排序后等距采样，并按包围盒自动裁剪归一化。
 */
function pointsFromMask(mask: MaskResult, options: SampleOptions): Float32Array | null {
  const size = Math.round(Math.sqrt(mask.foreground.length));
  const { foreground } = mask;
  const edges: Array<{ x: number; y: number; order: number }> = [];
  const interiors: Array<{ x: number; y: number; order: number }> = [];

  const startX = Math.max(2, mask.minX);
  const endX = Math.min(size - 3, mask.maxX);
  const startY = Math.max(2, mask.minY);
  const endY = Math.min(size - 3, mask.maxY);

  for (let y = startY; y <= endY; y += 1) {
    for (let x = startX; x <= endX; x += 1) {
      if (!foreground[y * size + x]) continue;
      const isEdge =
        !foreground[y * size + x - 2] ||
        !foreground[y * size + x + 2] ||
        !foreground[(y - 2) * size + x] ||
        !foreground[(y + 2) * size + x];
      const point = { x, y, order: morton(x, y) };
      if (isEdge) edges.push(point);
      else interiors.push(point);
    }
  }

  if (!edges.length && !interiors.length) return null;

  edges.sort((a, b) => a.order - b.order);
  interiors.sort((a, b) => a.order - b.order);

  const count = Math.max(1, Math.round(options.count));
  const edgeRatio = options.edgeRatio ?? 0.38;
  const jitterRatio = options.jitter ?? 1.0;

  const centerX = (mask.minX + mask.maxX) / 2;
  const centerY = (mask.minY + mask.maxY) / 2;
  let half = Math.max(mask.maxX - mask.minX, mask.maxY - mask.minY) / 2 * 1.06;
  if (half < 1) half = 1;

  const points = new Float32Array(count * 2);

  const fill = (pool: typeof edges, total: number, offset: number): void => {
    if (total <= 0 || !pool.length) return;
    const stride = pool.length / total;
    // 抖动幅度按采样间距缩放：池越密、相邻采样点越远，需要越大的抖动才能打散规则栅格
    const jitter = stride * jitterRatio;
    for (let k = 0; k < total; k += 1) {
      const item = pool[Math.min(pool.length - 1, Math.floor(k * stride))];
      const slot = offset + k;
      const offsetX = (hash(slot * 97 + 5) - 0.5) * jitter;
      const offsetY = (hash(slot * 89 + 7) - 0.5) * jitter;
      points[slot * 2] = (item.x - centerX + offsetX) / half;
      points[slot * 2 + 1] = (item.y - centerY + offsetY) / half;
    }
  };

  let edgeTotal: number;
  let interiorTotal: number;
  if (!edges.length) {
    edgeTotal = 0;
    interiorTotal = count;
  } else if (!interiors.length) {
    edgeTotal = count;
    interiorTotal = 0;
  } else {
    edgeTotal = clamp(Math.round(count * edgeRatio), 1, Math.min(edges.length, count));
    interiorTotal = count - edgeTotal;
  }

  fill(edges, edgeTotal, 0);
  fill(interiors, interiorTotal, edgeTotal);
  return points;
}

/** 采样入口：素材 → 归一化粒子坐标。无法识别前景时返回 null */
export function buildPoints(source: ShapeSource, options: SampleOptions): Float32Array | null {
  const size = Math.round(options.size ?? DEFAULT_SAMPLE_SIZE);
  const canvas = renderSource(source, size);
  const mask = buildMask(canvas, options);
  if (!mask) return null;
  return pointsFromMask(mask, options);
}

/*
 * ===================== GPU 采样（particle-morph-gpu.ts 消费） =====================
 *
 * Canvas 2D 引擎的清晰度天花板在「粒子预算 ≥ 边缘像素数」：粒子数被每帧 fill
 * 成本锁死在几千，采样画布只能按预算反推缩小（见 portrait-shape.ts 的查表）。
 * GPU 点精灵没有这个约束 —— 一次 drawArrays 画 4 万个点和画 4 千个成本几乎一样，
 * 所以 GPU 采样策略完全不同：**全量保留前景像素，只有超出预算才均匀抽样**，
 * 且采样画布按预算自适应选最大可用档，把素材的原生细节吃满。
 */

/** GPU 采样的候选画布边长，从大到小试，取第一个「前景像素总数 ≤ 预算」的档 */
const GPU_SAMPLE_SIZES = [512, 448, 384, 320, 288, 256, 224, 192, 160, 128, 96];

export interface PointCloud {
  /** 归一化坐标（-1..1），count×2 */
  positions: Float32Array;
  /** 逐粒子明度（0..1，取自素材像素的 luma），供 GPU 端按明度映射颜色 */
  shade: Float32Array;
  /** 逐粒子本色 RGB（0..1，取自素材像素），colorMode='vertex' 时消费 */
  colors: Float32Array;
  count: number;
}

/** 统计参与采样的前景像素数（与 pointsFromMask 同样的 2px 内缩边界） */
function countForegroundPixels(mask: MaskResult): number {
  const size = Math.round(Math.sqrt(mask.foreground.length));
  const startX = Math.max(2, mask.minX);
  const endX = Math.min(size - 3, mask.maxX);
  const startY = Math.max(2, mask.minY);
  const endY = Math.min(size - 3, mask.maxY);
  let total = 0;
  for (let y = startY; y <= endY; y += 1) {
    for (let x = startX; x <= endX; x += 1) {
      if (mask.foreground[y * size + x]) total += 1;
    }
  }
  return total;
}

/**
 * GPU 采样入口：素材 → 全量点云（位置 + 明度）。
 *
 * - `options.size` 缺省时按预算自适应：从 512 起从大到小试，取第一个
 *   「前景像素总数 ≤ 预算×1.05」的画布档；不存在更小的可用档时接受最后一档
 *   （宁可均匀抽样也别丢掉整个形态）。每次探测就是一次 mask 构建，512² 量级
 *   总成本在 10ms 上下，且发生在惰性初始化里。
 * - 超预算时按 Morton 序等距抽样 + 抖动，与 pointsFromMask 的 fill() 同一套
 *   手法；预算远大于前景数时 stride < 1 会在同像素附近落多颗抖动粒子，
 *   观感是笔画更实，不会结块。
 */
export function buildPointCloud(source: ShapeSource, options: SampleOptions): PointCloud | null {
  const budget = Math.max(1, Math.round(options.count));

  let size = 0;
  let mask: MaskResult | null = null;
  let data: Uint8ClampedArray | null = null;
  const candidates = options.size ? [Math.round(options.size)] : GPU_SAMPLE_SIZES;
  for (const candidate of candidates) {
    const canvas = renderSource(source, candidate);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    data = ctx.getImageData(0, 0, candidate, candidate).data;
    const built = buildMask(canvas, options);
    if (!built) continue;
    size = candidate;
    mask = built;
    if (countForegroundPixels(built) <= budget * 1.05) break;
  }
  if (!mask || !data || !size) return null;

  const foreground = mask.foreground;
  const pool: Array<{ x: number; y: number; order: number }> = [];
  const startX = Math.max(2, mask.minX);
  const endX = Math.min(size - 3, mask.maxX);
  const startY = Math.max(2, mask.minY);
  const endY = Math.min(size - 3, mask.maxY);
  for (let y = startY; y <= endY; y += 1) {
    for (let x = startX; x <= endX; x += 1) {
      if (!foreground[y * size + x]) continue;
      pool.push({ x, y, order: morton(x, y) });
    }
  }
  if (!pool.length) return null;
  pool.sort((a, b) => a.order - b.order);

  const centerX = (mask.minX + mask.maxX) / 2;
  const centerY = (mask.minY + mask.maxY) / 2;
  let half = (Math.max(mask.maxX - mask.minX, mask.maxY - mask.minY) / 2) * 1.06;
  if (half < 1) half = 1;

  const count = budget;
  const stride = pool.length / count;
  const jitter = stride * (options.jitter ?? 1.0);
  const positions = new Float32Array(count * 2);
  const shade = new Float32Array(count);
  const colors = new Float32Array(count * 3);

  for (let k = 0; k < count; k += 1) {
    const item = pool[Math.min(pool.length - 1, Math.floor(k * stride))];
    const offsetX = (hash(k * 97 + 5) - 0.5) * jitter;
    const offsetY = (hash(k * 89 + 7) - 0.5) * jitter;
    positions[k * 2] = (item.x - centerX + offsetX) / half;
    positions[k * 2 + 1] = (item.y - centerY + offsetY) / half;

    const index = (item.y * size + item.x) * 4;
    colors[k * 3] = data[index] / 255;
    colors[k * 3 + 1] = data[index + 1] / 255;
    colors[k * 3 + 2] = data[index + 2] / 255;
    shade[k] = clamp(
      (0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]) / 255,
      0,
      1,
    );
  }

  return { positions, shade, colors, count };
}

export function isMobileLayout(): boolean {
  return window.matchMedia('(max-width: 760px), (pointer: coarse)').matches;
}

export class ParticleMorph {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly options: Required<
    Pick<
      ParticleMorphOptions,
      | 'transitionMs'
      | 'holdMs'
      | 'autoRotate'
      | 'palette'
      | 'bandAlpha'
      | 'paletteDim'
      | 'additive'
      | 'sizeSpread'
      | 'glowStrength'
      | 'glowAlpha'
      | 'dotRadius'
      | 'pointerPush'
      | 'maxPixelRatio'
    >
  >;
  private readonly callbacks: Pick<
    ParticleMorphOptions,
    'onShapeChange' | 'onDegrade' | 'onStats'
  >;

  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly finePointer = window.matchMedia('(pointer: fine)');
  private readonly mobile: boolean;

  private shapes: MorphShape[] = [];
  private cache = new Map<string, Float32Array>();
  private count: number;

  private from: Float32Array | null = null;
  private to: Float32Array | null = null;
  private displayed: Float32Array | null = null;

  private bands = new Uint8Array(0);
  private delay = new Float32Array(0);
  private arc = new Float32Array(0);
  private arcDirection = new Float32Array(0);
  private burst = new Float32Array(0);
  private driftAmp = new Float32Array(0);
  private driftSpeed = new Float32Array(0);
  private driftPhase = new Float32Array(0);
  private dustGate = new Uint8Array(0);
  /** 逐粒子的尺寸档位（0..SIZE_LEVELS-1），sizeSpread > 0 时使用 */
  private sizeLevel = new Uint8Array(0);
  private dustDistance = new Float32Array(0);

  private active = -1;
  private transitionStart = 0;
  private transitionDuration = 0;
  private nextSwitchAt = 0;
  private manualUntil = 0;
  private paused = false;
  private visible = true;
  private running = false;
  private frameHandle = 0;
  private lastPaint = 0;
  private frameInterval: number;
  private drawStep = 1;
  private degraded = false;
  private timing: number[] = [];
  private fills = 0;

  private width = 0;
  private height = 0;

  private pointerX = -1e5;
  private pointerY = -1e5;
  private pointerActive = false;

  private fpsFrames: number[] = [];
  private lastStatsAt = 0;

  private intersectionObserver: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly handleResize = (): void => this.resize();

  /**
   * ResizeObserver 回调里的 `contentRect` 是**布局盒**尺寸，不受祖先 `transform` 影响。
   * 这一条很关键：元素常带入场动画（如 `transform: scale(0.97)`），此时
   * `getBoundingClientRect()` 会返回缩放后的尺寸，拿它初始化后备缓冲会得到模糊的画布。
   */
  private readonly handleElementResize = (entries: ResizeObserverEntry[]): void => {
    const box = entries[0]?.contentRect;
    if (!box || box.width < 1 || box.height < 1) return;
    this.applySize(box.width, box.height);
  };

  private readonly handleVisibility = (): void => {
    if (document.hidden) {
      this.cancelFrame();
      this.emitStats();
    } else {
      this.requestFrame();
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerX = event.clientX - rect.left;
    this.pointerY = event.clientY - rect.top;
    this.pointerActive = true;
  };

  private readonly handlePointerLeave = (): void => {
    this.pointerActive = false;
  };

  private readonly handleMotionChange = (): void => {
    this.resetPerformance();
    this.requestFrame();
    this.emitStats();
  };

  constructor(canvas: HTMLCanvasElement, options: ParticleMorphOptions = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mobile = isMobileLayout();
    this.count = options.count ?? (this.mobile ? 1600 : 4200);
    this.options = {
      transitionMs: options.transitionMs ?? 1500,
      holdMs: options.holdMs ?? 2600,
      autoRotate: options.autoRotate ?? true,
      palette: options.palette ?? [
        [15, 118, 110],
        [13, 148, 136],
        [45, 212, 191],
      ],
      bandAlpha: options.bandAlpha ?? [0.72, 0.6, 0.42],
      paletteDim: options.paletteDim ?? 0.35,
      additive: options.additive ?? false,
      sizeSpread: options.sizeSpread ?? 0,
      glowStrength: options.glowStrength ?? 1,
      glowAlpha: options.glowAlpha ?? 0.07,
      dotRadius: options.dotRadius ?? (this.mobile ? 0.75 : 0.85),
      pointerPush: options.pointerPush ?? (this.mobile ? 30 : 64),
      maxPixelRatio: options.maxPixelRatio ?? (this.mobile ? 1.25 : 1.5),
    };
    this.callbacks = {
      onShapeChange: options.onShapeChange,
      onDegrade: options.onDegrade,
      onStats: options.onStats,
    };
    this.frameInterval = this.mobile ? 1000 / 30 : 0;
    this.rebuildParticleConstants();
  }

  get shapesList(): readonly MorphShape[] {
    return this.shapes;
  }

  get activeIndex(): number {
    return this.active;
  }

  get particleCount(): number {
    return this.count;
  }

  get isStatic(): boolean {
    return this.reducedMotion.matches;
  }

  /**
   * 替换形态集合；已缓存的同名形态会复用采样结果。
   *
   * `keepActive` 用于**异步追加**形态的场景（如后解码完的位图素材插到列表最前）：
   * 若当前形态在新列表里仍然存在就维持在它上面，不要把访客已经选好的形态顶掉。
   * 默认行为是回到第一个形态。
   */
  setShapes(shapes: MorphShape[], { keepActive = false }: { keepActive?: boolean } = {}): void {
    const currentKey = this.shapes[this.active]?.key;

    this.shapes = shapes;
    for (const key of Array.from(this.cache.keys())) {
      if (!shapes.some((shape) => shape.key === key)) this.cache.delete(key);
    }
    if (!shapes.length) return;

    if (keepActive && currentKey) {
      const index = shapes.findIndex((shape) => shape.key === currentKey);
      if (index >= 0) {
        if (index !== this.active) this.goTo(index);
        return;
      }
    }
    this.goTo(0);
  }

  addShape(shape: MorphShape): number {
    this.shapes.push(shape);
    return this.shapes.length - 1;
  }

  /** 切换形态；manual 为 true 时延长停留，避免自动轮播立刻打断用户操作 */
  goTo(index: number, manual = false): void {
    const shape = this.shapes[index];
    if (!shape) return;

    let points = this.cache.get(shape.key);
    if (!points) {
      const built = buildPoints(shape.source, {
        count: this.count,
        ...shape.sample,
      });
      if (!built) return;
      points = built;
      this.cache.set(shape.key, points);
    }

    this.from = this.displayed ? Float32Array.from(this.displayed) : points;
    this.to = points;
    if (!this.displayed) this.displayed = Float32Array.from(points);

    const now = performance.now();
    this.transitionStart = now;
    this.transitionDuration = this.options.transitionMs;
    this.nextSwitchAt = now + this.options.transitionMs + this.options.holdMs;
    if (manual) this.manualUntil = now + 7000;

    this.active = index;
    this.timing = [];
    this.callbacks.onShapeChange?.(shape, index);
    this.requestFrame();
  }

  next(): void {
    if (!this.shapes.length) return;
    this.goTo((this.active + 1) % this.shapes.length);
  }

  /** 更换粒子数：重建常量与全部形态采样 */
  setCount(count: number): void {
    const next = Math.max(200, Math.round(count));
    if (next === this.count) return;
    this.count = next;
    this.cache.clear();
    this.rebuildParticleConstants();
    this.resetPerformance();
    this.goTo(Math.max(0, this.active), true);
  }

  setAutoRotate(enabled: boolean): void {
    this.options.autoRotate = enabled;
    this.nextSwitchAt = performance.now() + this.options.transitionMs + this.options.holdMs;
    this.resetPerformance();
    this.requestFrame();
  }

  /** 外部暂停（例如用户点击暂停按钮）；静止状态下不产生任何帧 */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.emitStats();
    this.requestFrame();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.applySize(rect.width, rect.height);
  }

  /** 按 CSS 像素尺寸重建后备缓冲；尺寸未变化时不动画布，避免白白清空重来 */
  private applySize(cssWidth: number, cssHeight: number): void {
    const width = Math.max(1, Math.round(cssWidth));
    const height = Math.max(1, Math.round(cssHeight));
    const pixelRatio = Math.min(window.devicePixelRatio || 1, this.options.maxPixelRatio);
    const backingWidth = Math.max(1, Math.round(width * pixelRatio));
    const backingHeight = Math.max(1, Math.round(height * pixelRatio));

    this.width = width;
    this.height = height;

    if (this.canvas.width === backingWidth && this.canvas.height === backingHeight) return;
    this.canvas.width = backingWidth;
    this.canvas.height = backingHeight;
    this.ctx?.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    if (this.displayed) this.requestFrame();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    window.addEventListener('resize', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibility);
    if (this.finePointer.matches) {
      this.canvas.addEventListener('pointermove', this.handlePointerMove);
      this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    }
    this.reducedMotion.addEventListener?.('change', this.handleMotionChange);

    if ('IntersectionObserver' in window) {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          this.visible = entries[0]?.isIntersecting ?? true;
          if (this.visible) this.requestFrame();
          else this.cancelFrame();
          this.emitStats();
        },
        { threshold: 0.08 },
      );
      this.intersectionObserver.observe(this.canvas);
    }

    if ('ResizeObserver' in window) {
      this.resizeObserver = new ResizeObserver(this.handleElementResize);
      this.resizeObserver.observe(this.canvas);
    }

    this.resize();
    this.requestFrame();
    requestAnimationFrame((time) => this.sampleFps(time));
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.cancelFrame();
    window.removeEventListener('resize', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.reducedMotion.removeEventListener?.('change', this.handleMotionChange);
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  destroy(): void {
    this.stop();
    this.cache.clear();
    this.shapes = [];
    this.displayed = null;
    this.from = null;
    this.to = null;
  }

  private resetPerformance(): void {
    this.timing = [];
    this.degraded = false;
    this.frameInterval = this.mobile ? 1000 / 30 : 0;
    this.drawStep = 1;
  }

  private rebuildParticleConstants(): void {
    const n = this.count;
    this.bands = new Uint8Array(n);
    this.delay = new Float32Array(n);
    this.arc = new Float32Array(n);
    this.arcDirection = new Float32Array(n);
    this.burst = new Float32Array(n);
    this.driftAmp = new Float32Array(n);
    this.driftSpeed = new Float32Array(n);
    this.driftPhase = new Float32Array(n);
    this.dustGate = new Uint8Array(n);
    this.sizeLevel = new Uint8Array(n);
    this.dustDistance = new Float32Array(n);

    for (let i = 0; i < n; i += 1) {
      const bandRoll = hash(i * 61 + 2);
      this.bands[i] = bandRoll < 0.5 ? 0 : bandRoll < 0.82 ? 1 : 2;
      this.delay[i] = hash(i * 23 + 31) * 0.38;
      this.arc[i] = 0.03 + hash(i * 11 + 3) * 0.065;
      this.arcDirection[i] = hash(i * 7 + 19) > 0.5 ? 1 : -1;
      this.burst[i] = 0.075 + hash(i * 29 + 17) * 0.25;
      this.driftAmp[i] = 0.55 + hash(i * 37 + 5) * (this.mobile ? 0.7 : 1.55);
      this.driftSpeed[i] = 0.00018 + hash(i * 41 + 9) * 0.00018;
      this.driftPhase[i] = hash(i * 43 + 13) * TAU;
      this.dustGate[i] = hash(i * 47 + 11) < 0.06 ? 1 : 0;
      this.dustDistance[i] = 2 + hash(i * 53 + 7) * (this.mobile ? 4 : 7);
      // 尺寸档位：偏小档多一些，少数粒子明显偏大 —— 这样才有疏密和颗粒感
      const sizeRoll = hash(i * 67 + 23);
      this.sizeLevel[i] = sizeRoll < 0.42 ? 0 : sizeRoll < 0.82 ? 1 : sizeRoll < 0.96 ? 2 : 3;
    }
  }

  /**
   * 按原始实现的规则更新粒子位置：
   * 每颗粒子错峰启动（延迟窗口 38%），路径由垂直弧线、径向爆发与切向扭转三项扰动叠加，
   * 三项都乘 `sin(π·progress)` 包络，保证起点与终点精确、中段自然炸散。
   */
  private updateDisplayed(time: number): number {
    const raw =
      this.transitionDuration <= 0
        ? 1
        : clamp((time - this.transitionStart) / this.transitionDuration, 0, 1);
    const { from, to, displayed } = this;
    if (!from || !to || !displayed) return raw;

    for (let i = 0; i < this.count; i += 1) {
      const index = i * 2;
      const delay = this.delay[i];
      const local = clamp((raw - delay) / (1 - delay), 0, 1);
      const progress = easeInOutCubic(local);
      const envelope = Math.sin(Math.PI * progress);

      const deltaX = to[index] - from[index];
      const deltaY = to[index + 1] - from[index + 1];
      const distance = Math.hypot(deltaX, deltaY) || 1;
      const midX = from[index] + deltaX * progress;
      const midY = from[index + 1] + deltaY * progress;
      const radial = Math.hypot(midX, midY) || 1;

      const offset = envelope * this.arc[i] * this.arcDirection[i];
      const blast = envelope * this.burst[i];
      const twist = this.arcDirection[i] * blast * 0.38;

      displayed[index] =
        midX - (deltaY / distance) * offset + (midX / radial) * blast - (midY / radial) * twist;
      displayed[index + 1] =
        midY + (deltaX / distance) * offset + (midY / radial) * blast + (midX / radial) * twist;
    }
    return raw;
  }

  /** 三段色带随形变进度整体过渡，避免形态切换时颜色跳变 */
  private paletteAt(time: number): [RGB, RGB, RGB] {
    const raw =
      this.transitionDuration <= 0
        ? 1
        : clamp((time - this.transitionStart) / this.transitionDuration, 0, 1);
    const mix = smoothstep(0.22, 0.78, easeInOutCubic(raw));
    const [first, second, third] = this.options.palette;
    const dim = this.options.paletteDim;
    const shift = (color: RGB, factor: number): RGB => [
      Math.round(clamp(color[0] * factor, 0, 255)),
      Math.round(clamp(color[1] * factor, 0, 255)),
      Math.round(clamp(color[2] * factor, 0, 255)),
    ];
    return [
      shift(first, 1 - mix * dim),
      shift(second, 1 - mix * dim),
      shift(third, 1 - mix * dim + mix * 0.2),
    ];
  }

  /** 同色粒子合并成一个路径一次 fill：4200 粒子只需 4 次 fill 调用；开启尺寸分层后为 3×档位数 */
  private draw(time: number): void {
    const ctx = this.ctx;
    const displayed = this.displayed;
    if (!ctx || !this.width || !this.height || !displayed) return;

    const palette = this.paletteAt(time);
    const staticMode = this.reducedMotion.matches;
    const breathing = staticMode ? 1 : 1 + Math.sin(time * 0.00052) * 0.006;
    const scale = Math.min(this.width, this.height) * (this.mobile ? 0.4 : 0.42) * breathing;
    const centerX = this.width / 2;
    const centerY = this.height / 2;
    const dot = this.options.dotRadius;
    const additive = this.options.additive;
    const sizeSpread = this.options.sizeSpread;
    const pointerRadius = Math.min(this.width, this.height) * 0.24;
    let fills = 0;

    ctx.clearRect(0, 0, this.width, this.height);
    ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';

    const levels = sizeSpread > 0 ? SIZE_LEVELS : 1;
    for (let level = 0; level < levels; level += 1) {
      const dotSize = levels === 1 ? dot : dot * SIZE_MULTIPLIERS[level];
      for (let band = 0; band < 3; band += 1) {
        const color = palette[band];
        let drew = false;
        ctx.beginPath();
        for (let i = 0; i < this.count; i += this.drawStep) {
          if (this.bands[i] !== band) continue;
          if (levels > 1 && this.sizeLevel[i] !== level) continue;
          drew = true;
          const index = i * 2;
        const amplitude = staticMode ? 0 : this.driftAmp[i];
        let x =
          centerX +
          displayed[index] * scale +
          Math.cos(time * this.driftSpeed[i] + this.driftPhase[i]) * amplitude;
        let y =
          centerY +
          displayed[index + 1] * scale +
          Math.sin(time * this.driftSpeed[i] * 0.83 + this.driftPhase[i]) * amplitude;

        if (this.dustGate[i]) {
          const length = Math.hypot(displayed[index], displayed[index + 1]) || 1;
          x += (displayed[index] / length) * this.dustDistance[i];
          y += (displayed[index + 1] / length) * this.dustDistance[i];
        }

        if (this.pointerActive && !staticMode) {
          const deltaX = x - this.pointerX;
          const deltaY = y - this.pointerY;
          const distance = Math.hypot(deltaX, deltaY);
          if (distance > 0 && distance < pointerRadius) {
            const strength = Math.pow(1 - distance / pointerRadius, 2) * this.options.pointerPush;
            const normalX = deltaX / distance;
            const normalY = deltaY / distance;
            x += normalX * strength - normalY * strength * 0.4;
            y += normalY * strength + normalX * strength * 0.4;
          }
        }

        ctx.moveTo(x + dotSize, y);
        ctx.arc(x, y, dotSize, 0, TAU);
      }
      if (drew) {
        ctx.fillStyle = `rgba(${color[0]},${color[1]},${color[2]},${this.options.bandAlpha[band]})`;
        ctx.fill();
        fills += 1;
      }
      }
    }

    /*
     * 辉光层：把每 N 个粒子画成一颗大而极淡的圆，重叠处靠加色混合自己累积成柔光。
     * 加色模式下额外补一层更大更淡的，光晕才有层次（近处亮、远处散）。
     */
    const glowPasses: Array<[number, number, number]> = additive
      ? [
          [2.6, 13, this.options.glowAlpha * this.options.glowStrength],
          [7.5, 7, this.options.glowAlpha * this.options.glowStrength * 0.34],
        ]
      : [[2.6, 13, this.options.glowAlpha * this.options.glowStrength]];

    const glowColor = palette[1];
    for (const [radius, stride, alpha] of glowPasses) {
      if (alpha <= 0) continue;
      let drew = false;
      ctx.beginPath();
      for (let i = 0; i < this.count; i += stride * this.drawStep) {
        drew = true;
        const index = i * 2;
        const x = centerX + displayed[index] * scale;
        const y = centerY + displayed[index + 1] * scale;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, TAU);
      }
      if (drew) {
        ctx.fillStyle = `rgba(${glowColor[0]},${glowColor[1]},${glowColor[2]},${alpha})`;
        ctx.fill();
        fills += 1;
      }
    }

    this.fills = fills;
  }

  private animate = (time: number): void => {
    this.frameHandle = 0;
    if (!this.displayed || document.hidden || !this.visible) return;
    if (this.frameInterval && time - this.lastPaint < this.frameInterval) {
      this.frameHandle = requestAnimationFrame(this.animate);
      return;
    }

    if (this.options.autoRotate && !this.paused && time >= this.nextSwitchAt && time >= this.manualUntil) {
      this.next();
      return;
    }

    const raw = this.updateDisplayed(time);
    this.draw(time);
    this.measurePerformance(time);

    this.lastPaint = time;
    if (!this.reducedMotion.matches && (!this.paused || raw < 1)) {
      this.frameHandle = requestAnimationFrame(this.animate);
    }
  };

  /** 连续采样帧耗时，平均超过 25ms（约 40fps）时自动降帧并减半绘制密度 */
  private measurePerformance(time: number): void {
    if (this.mobile || !this.lastPaint || this.timing.length >= 90) return;
    const elapsed = time - this.lastPaint;
    if (elapsed < 80) this.timing.push(elapsed);
    if (this.timing.length === 90) {
      const average = this.timing.reduce((sum, value) => sum + value, 0) / this.timing.length;
      if (average > 25 && !this.degraded) {
        this.degraded = true;
        this.frameInterval = 1000 / 30;
        this.drawStep = DEGRADED_DRAW_STEP;
        this.callbacks.onDegrade?.(average);
      }
    }
  }

  private requestFrame(): void {
    if (this.frameHandle || !this.displayed || document.hidden || !this.visible) return;
    if (this.reducedMotion.matches) {
      const now = performance.now();
      this.updateDisplayed(now);
      /*
       * 静态模式没有后续帧，必须直接落到目标形态。
       *
       * updateDisplayed 在 now≈transitionStart 时算出的 raw≈0，画出来的是过渡的**起始**帧，
       * 而 onShapeChange 已经把**目标**形态通知出去了 —— 于是标签显示新形态、画面却停在旧形态。
       * 触发路径很常见：人像是异步解码的，解码完成后再 setShapes 一次，
       * 此时标签已切到「应用图标」，画布上仍是品牌标识。
       */
      if (this.to && this.displayed.length === this.to.length) this.displayed.set(this.to);
      this.draw(now);
      this.emitStats();
      return;
    }
    this.frameHandle = requestAnimationFrame(this.animate);
  }

  private cancelFrame(): void {
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
  }

  private emitStats(): void {
    const onStats = this.callbacks.onStats;
    if (!onStats) return;
    let mode: MorphStats['mode'] = 'running';
    if (this.reducedMotion.matches) mode = 'static';
    else if (this.degraded) mode = 'degraded';
    else if (this.paused || !this.visible || document.hidden) mode = 'paused';

    const frames = this.fpsFrames;
    let fps = 0;
    if (frames.length > 2) {
      const span = frames[frames.length - 1] - frames[0];
      fps = span > 0 ? ((frames.length - 1) * 1000) / span : 0;
    }
    onStats({ fps, count: this.count, fills: this.fills, mode });
  }

  /** 独立于渲染循环的帧率采样，暂停时也能反映真实帧率 */
  private sampleFps(time: number): void {
    if (!this.running) return;
    this.fpsFrames.push(time);
    if (this.fpsFrames.length > 30) this.fpsFrames.shift();
    if (time - this.lastStatsAt > 400) {
      this.lastStatsAt = time;
      this.emitStats();
    }
    requestAnimationFrame((next) => this.sampleFps(next));
  }
}
