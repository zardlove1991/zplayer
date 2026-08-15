# ZPlayer Desktop 应用图标

## 文件清单

| 文件 | 用途 |
| --- | --- |
| `icon.png` | 1024x1024 主图标源（与 mobile 端同款 logo，来自 `apps/mobile/unpackage/res/icons/1024x1024.png`），electron-builder 配置 `"icon": "build/icon.png"` 指向它 |
| `icon.ico` | Windows 多尺寸（16/24/32/48/64/128/256），NSIS 安装包 / exe 图标 |
| `icon.icns` | macOS 多尺寸（16~1024 共 11 个 chunk），dmg / .app 图标 |
| `icons/*.png` | 主图标各尺寸 PNG 导出 |
| `../public/icon-*.png` | 窗口 favicon / 托盘图标（index.html 引用，托盘 base64 内嵌于 electron/main.js） |

## 设计规范

- 与移动端（H5 / APP）完全一致的品牌 logo：深青底 + 暖色吉祥物 + 青绿点缀，全出血不透明方块
- macOS / Windows 11 系统会自动对桌面图标做圆角蒙版，无需额外处理

## 再生成方法

```bash
cd apps/desktop
node scripts/gen-icons.mjs   # 需仓库根 node_modules 的 pngjs（pnpm workspace 已提升）
```

脚本以 `build/icon.png`（1024 主源）为输入，面积平均降采样生成全部尺寸 PNG + ICO + ICNS + public favicon，并打印托盘 32px base64（替换 `electron/main.js` 的 `TRAY_ICON_B64` 即可）。若 mobile 端更新了 logo，先把新 `1024x1024.png` 覆盖到 `build/icon.png` 再跑脚本。
