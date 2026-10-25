// MV3 manifest（CRXJS 驱动构建：content script / popup / options / service worker 全从此文件生成产物）。
// 图标与桌面端应用图标同源（apps/desktop/public/icon-*.png 直接拷贝到 icons/，尺寸已逐一校验）；
// chrome-extensions skill 强制规则：引用的图标必须是真实存在且尺寸正确的文件，缺尺寸宁可少一档
// （无 48px 预缩放版，Chrome 用 128 缩放，不强行生成）。不上 Chrome Web Store（VIP 场景与商店政策互斥）。
import type { ManifestV3Export } from '@crxjs/vite-plugin'

export default {
  manifest_version: 3,
  name: 'zplayer 接管助手',
  description: '在任意剧集页接管播放器：识别内容，从聚合源直接播。批1：源管理 + 搜索。',
  version: '0.1.0',
  icons: {
    16: 'icons/icon-16.png',
    32: 'icons/icon-32.png',
    128: 'icons/icon-128.png',
  },
  // dev 模式加载（chrome://extensions → 开发者模式 → 加载已解压 dist/），
  // 不上 Chrome Web Store（VIP 场景与商店政策互斥，spec §1.1）
  action: {
    default_popup: 'src/popup/index.html',
    default_title: 'zplayer',
    default_icon: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
    },
  },
  options_ui: {
    page: 'src/options/index.html',
    open_in_tab: true,
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  // 批2 实装识别 + 浮条 + 覆盖层；批1 只验证 CRXJS content script 构建链路
  content_scripts: [
    {
      matches: ['<all_urls>'],
      js: ['src/content/index.ts'],
      run_at: 'document_idle',
    },
  ],
  permissions: ['storage', 'contextMenus'],
  // CMS 源域名不可预知 + 批2 要在任意剧集页注入，只能全量；无商店审核顾虑（spec §1.1）。
  // 127.0.0.1 显式条目：Chrome 138+ LNA 对扩展 fetch 本机回环的拦截对显式声明更宽容
  // （<all_urls> 通配与 LNA 检查的交互在 2026-10-24 验证中；见 win-cdp-sync-probe.mts）
  host_permissions: ['<all_urls>', 'http://127.0.0.1/*', 'http://localhost/*'],
} satisfies ManifestV3Export
