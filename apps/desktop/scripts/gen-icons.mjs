// 从 mobile 端同款 1024 图标重新生成 ZPlayer Desktop 全部图标产物
// 用法: node scripts/gen-icons.mjs   （在 apps/desktop 下）
// 依赖: 仓库根 node_modules 的 pngjs（纯 JS，pnpm workspace 已提升）
import { PNG } from 'pngjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, 'build');
const ICONS = path.join(BUILD, 'icons');
const PUBLIC = path.join(ROOT, 'public');

fs.mkdirSync(ICONS, { recursive: true });
fs.mkdirSync(PUBLIC, { recursive: true });

// 主源：mobile 端同款 logo（apps/mobile/unpackage/res/icons/1024x1024.png）
const MASTER_PATH = path.join(BUILD, 'icon.png');
const master = PNG.sync.read(fs.readFileSync(MASTER_PATH));

// 面积平均降采样（缩小质量优于双线性，无摩尔纹）
function resizePNG(src, outSize) {
  const sw = src.width, sh = src.height, sData = src.data;
  const out = new PNG({ width: outSize, height: outSize });
  const oData = out.data;
  const scale = sw / outSize;
  for (let y = 0; y < outSize; y++) {
    const sy0 = y * scale, sy1 = Math.min(sh, (y + 1) * scale);
    const iy0 = Math.floor(sy0), iy1 = Math.max(iy0 + 1, Math.min(sh, Math.ceil(sy1)));
    for (let x = 0; x < outSize; x++) {
      const sx0 = x * scale, sx1 = Math.min(sw, (x + 1) * scale);
      const ix0 = Math.floor(sx0), ix1 = Math.max(ix0 + 1, Math.min(sw, Math.ceil(sx1)));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let iy = iy0; iy < iy1; iy++) {
        const wy = Math.min(sy1, iy + 1) - Math.max(sy0, iy);
        for (let ix = ix0; ix < ix1; ix++) {
          const wgt = (Math.min(sx1, ix + 1) - Math.max(sx0, ix)) * wy;
          const idx = (iy * sw + ix) * 4;
          r += sData[idx] * wgt; g += sData[idx + 1] * wgt;
          b += sData[idx + 2] * wgt; a += sData[idx + 3] * wgt;
          count += wgt;
        }
      }
      const oi = (y * outSize + x) * 4;
      oData[oi] = Math.round(r / count);
      oData[oi + 1] = Math.round(g / count);
      oData[oi + 2] = Math.round(b / count);
      oData[oi + 3] = Math.round(a / count);
    }
  }
  return out;
}

function buildIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...pngs.map(p => p.data)]);
}

function buildIcns(chunks) {
  let total = 8;
  const parts = [];
  for (const { type, data } of chunks) {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(8 + data.length, 4);
    parts.push(head, data);
    total += 8 + data.length;
  }
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'ascii');
  header.writeUInt32BE(total, 4);
  return Buffer.concat([header, ...parts]);
}

// 1) 各尺寸 PNG
const masterSizes = [1024, 512, 256, 128, 64, 48, 32, 24, 16];
const masterPngs = {};
for (const s of masterSizes) {
  masterPngs[s] = PNG.sync.write(resizePNG(master, s));
  fs.writeFileSync(path.join(ICONS, `icon-${s}.png`), masterPngs[s]);
}
fs.writeFileSync(path.join(BUILD, 'icon.png'), masterPngs[1024]);

// 2) Windows .ico（PNG 内嵌，16~256）
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
fs.writeFileSync(path.join(BUILD, 'icon.ico'), buildIco(icoSizes.map(s => ({ size: s, data: masterPngs[s] }))));

// 3) macOS .icns（11 chunk，16~1024）
const icnsChunks = [
  { type: 'icp4', data: masterPngs[16] },
  { type: 'icp5', data: masterPngs[32] },
  { type: 'icp6', data: masterPngs[64] },
  { type: 'ic07', data: masterPngs[128] },
  { type: 'ic08', data: masterPngs[256] },
  { type: 'ic09', data: masterPngs[512] },
  { type: 'ic10', data: masterPngs[1024] },
  { type: 'ic11', data: masterPngs[64] },
  { type: 'ic12', data: masterPngs[128] },
  { type: 'ic13', data: masterPngs[512] },
  { type: 'ic14', data: masterPngs[1024] },
];
fs.writeFileSync(path.join(BUILD, 'icon.icns'), buildIcns(icnsChunks));

// 4) public/ favicon / 托盘（同款 logo）
for (const s of [16, 32, 64, 128, 192, 512]) {
  fs.writeFileSync(path.join(PUBLIC, `icon-${s}.png`), masterPngs[s] || PNG.sync.write(resizePNG(master, s)));
}
if (fs.existsSync(path.join(PUBLIC, 'icon.svg'))) fs.unlinkSync(path.join(PUBLIC, 'icon.svg'));

// 5) 托盘 base64（替换 electron/main.js 的 TRAY_ICON_B64）
console.log('TRAY_B64=' + fs.readFileSync(path.join(PUBLIC, 'icon-32.png')).toString('base64'));
console.log('icons regenerated from mobile logo -> build/icon.png, icon.ico, icon.icns, public/icon-*.png');
