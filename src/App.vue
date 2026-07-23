<script setup lang="ts">
import { useSettingStore } from '@/stores/setting';
import { useSiteStore } from '@/stores/site';
import { useSiteHealthStore } from '@/stores/site-health';
import { useSiteHealth } from '@/composables/useSiteHealth';
import { pruneOrphans } from '@/utils/site-health';
import { episodeDir } from '@/utils/cache-video/paths';

onLaunch(() => {
  // 首屏渲染前同步一次原生 tabBar 背景色，避免 H5 上原生 tabBar 默认白底与页面底色对比突兀
  syncNativeTabBarStyle();
  // 启动时核对 video-cache store vs 文件系统,异步执行不阻塞首屏
  reconcileVideoCacheOnBoot().catch((e) => console.warn('[video-cache] reconcile failed:', e));
  // 启动时清理已删除源的孤儿健康记录,后台跑全量健康检测
  const siteStore = useSiteStore();
  const healthStore = useSiteHealthStore();
  healthStore.results = pruneOrphans(healthStore.results, siteStore.sites.map(s => s.id));
  useSiteHealth().checkAllInBackground().catch((e) => console.warn('[site-health] launch check failed:', e));
});

// 视频缓存:启动时核对 store 索引 vs plus.io 沙盒,标记已不存在的目录为 corrupted
async function reconcileVideoCacheOnBoot() {
  // #ifdef APP-PLUS
  const { useVideoCacheStore } = await import('@/stores/video-cache')
  const store = useVideoCacheStore()
  store.pruneRemovedKeys()

  const declare = plus.io as any
  if (!declare?.resolveLocalFileSystemURL) return

  const checkDir = (path: string): Promise<boolean> =>
    new Promise((resolve) => {
      declare.resolveLocalFileSystemURL(
        path,
        () => resolve(true),
        () => resolve(false),
      )
    })

  for (const entry of Object.values(store.entries)) {
    // v2 扁平路径：<cacheRoot>/<剧名 (hash)>/EP<NN>-<集名>（m3u8 / html 同目录，文件名不冲突）
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    const exists = await checkDir(dir)
    console.log(`[cache-reconcile] ${entry.key} exists=${exists} status=${entry.status} dir=${dir}`)
    if (exists) {
      // 文件在：修复之前 reconcile 用 v1 旧路径误标 corrupted 的 entry
      if (entry.status === 'corrupted') entry.status = 'completed'
      entry.lastAccessedAt = Date.now()
    }
    else if (entry.status === 'completed') {
      // 文件确实不在：completed 降级 corrupted
      entry.status = 'corrupted'
    }
  }
  store.updateQuotaWarning()
  // #endif
}

const settingStore = useSettingStore();

// 把当前主题色注入 :root CSS 变量
// 主题色变量只设 :root，<page> 通过 CSS 继承自动生效
function syncAccentColor() {
  const hex = settingStore.currentThemeColor.primary
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!m) return
  const r = parseInt(m[1], 16)
  const g = parseInt(m[2], 16)
  const b = parseInt(m[3], 16)
  const rgb = `${r}, ${g}, ${b}`

  const root = document.documentElement
  root.style.setProperty('--zy-accent', hex)
  root.style.setProperty('--zy-accent-rgb', rgb)
  root.style.setProperty('--zy-accent-dark', `rgb(${Math.round(r * 0.8)}, ${Math.round(g * 0.8)}, ${Math.round(b * 0.8)})`)
  root.style.setProperty('--zy-accent-darker', `rgb(${Math.round(r * 0.6)}, ${Math.round(g * 0.6)}, ${Math.round(b * 0.6)})`)
  root.style.setProperty('--wot-color-theme', hex)
  root.style.setProperty('--wot-color-theme-rgb', rgb)
}

// 原生 tabBar 背景锁定为页面背景色 #f5f5f5，避免出现"白色横条"
function syncNativeTabBarStyle() {
  // #ifdef APP-VUE
  try {
    uni.setTabBarStyle({ backgroundColor: '#f5f5f5' });
  } catch {
    // tabBar 尚未就绪时静默忽略，下一次 watch 触发会再尝试
  }
  // #endif
}

watch(
  () => settingStore.themeColorValue,
  () => {
    syncAccentColor();
    syncNativeTabBarStyle();
  },
  { immediate: true },
);
</script>
<!-- eslint-disable vue-scoped-css/enforce-style-type -->
<style lang="scss">
::-webkit-scrollbar {
  display: none;
}

/* 静态变量：页面背景、文字色等，不会动态变更，放 :root 和 page 都安全 */
:root,
page {
  --zy-bg: #f5f5f5;
  --zy-bg-rgb: 245, 245, 245;
  --zy-bg-card: #ffffff;
  --zy-bg-card-hover: #f0f0f0;
  --zy-text: #1a1a2e;
  --zy-text-secondary: #6b6878;
  --zy-text-dim: #999;
  --zy-border: rgba(0, 0, 0, 0.06);
}

/* 动态主题色变量：只放 :root，JS 通过 inline style 覆盖
   不能放 page —— CSS 规则 page { --zy-accent } 直接命中 <page> 元素，
   会覆盖从 :root 继承来的 JS inline style 值，导致主题切换不生效 */
:root {
  --zy-accent: #10b981;
  --zy-accent-rgb: 16, 185, 129;
  --zy-accent-dark: rgb(13, 148, 103);
  --zy-accent-darker: rgb(10, 111, 77);
  --wot-color-theme: #10b981;
  --wot-color-theme-rgb: 16, 185, 129;
}
</style>
