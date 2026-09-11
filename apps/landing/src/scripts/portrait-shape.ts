/**
 * 应用图标（人像）形态
 *
 * 和其他形态不同，这是位图插画而不是矢量剪影，必须走特殊提取才可用：
 * 原图 alpha 覆盖率 100%（完全不透明），直接采样会得到一个实心方块。
 *
 * 当前采用**梯度（线稿）**模式，理由与实测依据：
 *   - 亮部模式（bgGate）出来的是实心人形剪影，看得出「一个人」但认不出是哪张脸；
 *     梯度模式保留发丝弧线、侧脸轮廓、五官与衣领褶皱，"ZARD" 字样也在，
 *     这才叫「把这张图标体现出来」。
 *   - 阈值是**绝对幅值**（在 `size` 指定的采样画布下）：41 只剩主线，26 细节最全，
 *     20 开始进噪点。256 画布下 26 会显得稀而乱，所以一度选了 30 —— 那是被下面
 *     这个「虚线」问题误导了，真正的原因见下。
 *   - 该模式下 **minBlob 必须留 0**：它清的是「孤立短线」而非亮部模式的「孤立碎点」，
 *     ≥14 会把笔画成片吃掉（脸部线条先碎）。两种模式下 minBlob 语义相反，别照搬。
 *
 * ## 脸糊掉的真正原因（2026-09-10 定位）
 *
 * 症状：脸部五官糊成一团散点，头发和衣服的线条断成虚线。
 *
 * 根因不在阈值，而在 `edgeRatio` 与 `size` 的组合：
 *   - `pointsFromMask` 把边缘点池和内部点池**分开配额**，默认 edgeRatio 只有 0.38，
 *     也就是 4200 个粒子里只有 1596 个去画轮廓，另外 2604 个落在「内部」。
 *   - 但梯度掩码里的「内部」根本不是「实心区域」，只是笔画较粗的地方，
 *     它们不是需要填充的面，抢走配额毫无收益。
 *   - 结果：1596 个粒子要覆盖 3405 个边缘像素，按 Morton 序等距抽样后
 *     **每个像素只留下 47%**，抽掉的那些像素就是线条上的洞 —— 观感即虚线。
 *   - 脸部受损最重，因为五官是全图最细的线条，被抽掉的比例最高。
 *
 * 修法：`edgeRatio: 1` + 让 `size` 匹配粒子预算。
 *   - `edgeRatio: 1` 时 `edgeTotal` 会被 `Math.min(edges.length, count)` 钳住，
 *     即「边缘像素够多就全用，不够就把粒子全给它」，不会浪费配额。
 *   - 此时线条是否连续只取决于一件事：**边缘像素数 ≤ 粒子数**（stride ≤ 1 即全覆盖）。
 *   - 边缘像素数随 `size` 超线性增长（画布越大解析出的细节越多），所以
 *     `size` 不能写死，必须按各端的粒子预算反推 —— 见 `portraitSample()`。
 *
 * 实测效果（555px 舞台，同渲染参数）：修前是人像轮廓的散点鬼影，
 * 修后侧脸、耳机耳罩（含音符）、发丝、衣领、"ZARD" 字样与波形都连成可读线条。
 *
 * 备选方案（若要和其他 5 个实心形态统一语言，可切回）：
 *   { bgGate: 300, minBlob: 30 } —— 实测 110 糊成一团、200 成形、300 轮廓最清晰、420 溶解；
 *   minBlob 调到 80 会把 "ZARD" 吃成 "RD"。
 *
 * 也试过 `edgeOverlay`（色块打底 ∪ 线条叠加，见引擎里该选项的注释）：
 * 主体确实更「实」，但头部会被 bgGate 填成一坨、反而糊掉发型，故未采用。
 *
 * 素材本身是 256×256、四角为不透明暗青 RGB≈(7,17,19)；`app-icon.webp`（10.8KB，q88）
 * 与无损源的梯度伪影差异可忽略（平坦区误判 26 vs 24 像素），无需换无损源。
 */

import type { MorphShape, SampleOptions } from '@zplayer/shared/particle';

/** 与 i18n 的 morph.chips[].key 对应 */
export const PORTRAIT_SHAPE_KEY = 'portrait';

/**
 * 该素材在 thr=26 下，各采样画布边长对应的**边缘像素数**（实测）。
 *
 * 这组数字是 `size` 取值的唯一依据：边缘像素数 ≤ 粒子数时线条才连得起来。
 * 它随 size **超线性**增长（画布越大，解析出的细节越多，172→256 增速约 1.9%/像素），
 * 所以不能用「每像素多少边缘点」的固定比例去推，只能查表。
 */
const EDGE_PIXELS: ReadonlyArray<readonly [size: number, edges: number]> = [
  [96, 1632],
  [112, 2041],
  [128, 2485],
  [144, 2955],
  [160, 3405],
  [176, 3889],
  [192, 4529],
  [224, 5658],
  [256, 6832],
];

/**
 * 按粒子预算反推采样画布：取「边缘像素数仍不超过粒子数」的最大 size。
 *
 * 在各端的实际取值：
 *   - 桌面 7200 → 256（6832 个边缘像素，stride 0.95，全覆盖，线条最细）
 *   - 移动 1600 → 96（1632，stride 1.02，基本全覆盖；画布只有 340px，
 *     size 再大就变成稀疏抽样，宁可笔触粗一点也不要有洞）
 *   - 省流 1400 → 96（1632 略超预算，抽掉约 15%，省流模式下可接受）
 *
 * 放开 5% 余量：连续两条曲线之间落点不齐，差几个像素的抽样在观感上没有区别，
 * 但能避免「刚好差 32 个粒子就掉一整档」这种悬崖。
 *
 * 【仅 Canvas 2D 兜底引擎消费】GPU 引擎走下面的 PORTRAIT_GPU_SAMPLE：
 * 它做全量像素采样、不按配额抽样，采样画布按预算自适应（见 buildPointCloud），
 * 不需要这张查表 —— 同一张人像在 GPU 端直接吃到 512 档的原生细节。
 */
export function portraitSample(count: number): Omit<SampleOptions, 'count'> {
  const budget = count * 1.05;
  let size = EDGE_PIXELS[0][0];
  for (const [candidate, edges] of EDGE_PIXELS) {
    if (edges <= budget) size = candidate;
  }
  return {
    edgeThreshold: 26,
    /* 线稿形态必须把配额全给轮廓，内部点池对线条连续性毫无帮助，见文件头 */
    edgeRatio: 1,
    size,
  };
}

/**
 * GPU 引擎（fullFrame 全采样）的应用图标采样参数：**1:1 原色还原**。
 *
 * 2026-09-11 起从「梯度线稿提取」切换为整图采样：
 *   - `fullFrame`：图标整张都是采样对象（含暗青底），不再只提线条；
 *   - `colorMode: 'vertex'`：粒子携带素材本色，图标以原色呈现在深色舞台上；
 *   - `dotScale: 2.6`：满覆盖需要大点径——点径 2.86px > 点距 ~1.5px，
 *     alpha 累积 ~95%+，色彩才顶得满（线稿形态则相反，点径必须细）；
 *   - `driftScale: 0.15`：色面形态的怠速漂移必须压到很低，否则整幅发虚。
 *
 * 阈值 26 / edgeRatio 1 / 查表选 size 这些线稿时代的参数仅剩 Canvas 2D
 * 兜底引擎（portraitSample）还在用——GPU 路径在 fullFrame 下全部不适用。
 */
export const PORTRAIT_GPU_SAMPLE: Omit<SampleOptions, 'count'> = {
  fullFrame: true,
  colorMode: 'vertex',
  dotScale: 2.6,
  driftScale: 0.15,
};

/**
 * 载入并解码图标素材。
 * 任何失败（网络、解码、尺寸为 0）都返回 null，由调用方按「没有这个形态」优雅降级——
 * 粒子区块不该因为一张可选的图片挂掉。
 *
 * `count` 必须与引擎当前粒子数一致：Canvas 2D 路径的采样画布要按粒子预算反推，
 * 两者不同步会退回虚线。GPU 路径传 `sample`（PORTRAIT_GPU_SAMPLE）覆盖默认值。
 */
export async function loadPortraitShape(
  url: string,
  count: number,
  sample: Omit<SampleOptions, 'count'> = portraitSample(count),
): Promise<MorphShape | null> {
  const image = new Image();
  image.decoding = 'async';
  image.src = url;

  try {
    await image.decode();
  } catch {
    return null;
  }
  if (!image.naturalWidth || !image.naturalHeight) return null;

  return {
    key: PORTRAIT_SHAPE_KEY,
    label: '应用图标',
    source: {
      kind: 'image',
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
    },
    sample,
  };
}
