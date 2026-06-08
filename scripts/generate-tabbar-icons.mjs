/**
 * 生成 uni-app 原生 tabBar 所需的 6 个 PNG 图标。
 *
 * 用法：node scripts/generate-tabbar-icons.mjs
 *
 * 关键设计：
 * 1. SVG viewBox = 24x24，内部 path 仍用 0-24 坐标（方便改）
 * 2. 整个 SVG 内容用 <g transform="translate(2 2) scale(0.83)"> 包裹
 *    - 把 0-24 内容缩小到 0-19.92，再平移 2px
 *    - 最终视觉内容在 2-22 范围，padding 一圈 2px
 *    - 三个图标的视觉中心都精确对齐到 (12, 12)
 * 3. stroke-width 写 2.4（缩放 0.83 后约 2px）保持视觉粗细
 * 4. 输出 PNG 81x81
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(__dirname, '../src/static/tabbar')
mkdirSync(outDir, { recursive: true })

const SIZE = 81
const COLOR_OFF = '#8a8a93'
const COLOR_ON = '#e8a838'

// 统一包裹：缩小 17% 后居中到 (12, 12)，三个图标视觉中心 + padding 一致
const wrap = (body, stroke) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <g transform="translate(2 2) scale(0.83)" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${body}</g>
</svg>`

const icons = {
  home: {
    // 屋顶顶点 (12, 3)，主体 4-20, 3-20，门在中下
    off: wrap(
      `<path d="M4 12 l8 -9 8 9 v8 a1 1 0 0 1 -1 1 h-4 v-5 h-4 v5 h-4 a1 1 0 0 1 -1 -1 z" />`,
      COLOR_OFF,
    ),
    on: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <g transform="translate(2 2) scale(0.83)" stroke-linejoin="round">
    <path d="M4 12 l8 -9 8 9 v8 a1 1 0 0 1 -1 1 h-4 v-5 h-4 v5 h-4 a1 1 0 0 1 -1 -1 z" fill="${COLOR_ON}" stroke="${COLOR_ON}" stroke-width="1.2" />
  </g>
</svg>`,
  },
  star: {
    // 顶点 (12, 3)，五角星 3-21, 3-20
    off: wrap(
      `<path d="M12 3 l2.5 5.5 l6 1 l-4.5 4.5 l1 6 l-5 -3 l-5 3 l1 -6 l-4.5 -4.5 l6 -1 z" />`,
      COLOR_OFF,
    ),
    on: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <g transform="translate(2 2) scale(0.83)" stroke-linejoin="round">
    <path d="M12 3 l2.5 5.5 l6 1 l-4.5 4.5 l1 6 l-5 -3 l-5 3 l1 -6 l-4.5 -4.5 l6 -1 z" fill="${COLOR_ON}" stroke="${COLOR_ON}" stroke-width="1.2" />
  </g>
</svg>`,
  },
  user: {
    // 头 cx=12, cy=8.5, r=3.5；身体半圆 4-20, 14-21
    off: wrap(
      `<circle cx="12" cy="8.5" r="3.5" />
       <path d="M4 21 c0 -4 3 -7 8 -7 s8 3 8 7" />`,
      COLOR_OFF,
    ),
    on: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <g transform="translate(2 2) scale(0.83)">
    <circle cx="12" cy="8.5" r="3.5" fill="${COLOR_ON}" stroke="${COLOR_ON}" stroke-width="1.2" />
    <path d="M4 21 c0 -4 3 -7 8 -7 s8 3 8 7" fill="${COLOR_ON}" stroke="${COLOR_ON}" stroke-width="1.2" stroke-linecap="round" />
  </g>
</svg>`,
  },
  live: {
    // 直播：摄像头外框 + 三角 play + 右上角红点
    off: wrap(
      `<rect x="3" y="6" width="13" height="12" rx="2" />
       <path d="M16 10 l5 -3 v10 l-5 -3 z" />
       <circle cx="18" cy="6" r="1.5" fill="${COLOR_OFF}" stroke="none" />`,
      COLOR_OFF,
    ),
    on: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <g transform="translate(2 2) scale(0.83)" stroke-linejoin="round">
    <rect x="3" y="6" width="13" height="12" rx="2" fill="${COLOR_ON}" stroke="${COLOR_ON}" stroke-width="1.2" />
    <path d="M16 10 l5 -3 v10 l-5 -3 z" fill="${COLOR_ON}" stroke="${COLOR_ON}" stroke-width="1.2" stroke-linejoin="round" />
    <circle cx="18" cy="6" r="1.5" fill="#ef4444" stroke="none" />
  </g>
</svg>`,
  },
}

for (const [name, { off, on }] of Object.entries(icons)) {
  for (const [state, svg] of Object.entries({ off, on })) {
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: SIZE },
      background: 'transparent',
    })
    const pngData = resvg.render().asPng()
    const filename = state === 'on' ? `${name}-active.png` : `${name}.png`
    writeFileSync(resolve(outDir, filename), pngData)
    // eslint-disable-next-line no-console
    console.log(`✓ ${filename} (${pngData.length} bytes)`)
  }
}
