<script setup lang="ts">
import { useSettingStore } from '@/stores/setting';
import { useSiteStore } from '@/stores/site';

onLaunch(() => {
  const siteStore = useSiteStore();
  siteStore.initDefaults();
  // 首屏渲染前同步一次原生 tabBar 背景色，避免 H5 上原生 tabBar 默认白底与页面底色对比突兀
  syncNativeTabBarStyle();
});

const settingStore = useSettingStore();

// 把当前主题色注入到 :root 上的 CSS 变量，CSS 里 var(--zy-accent) / var(--wot-color-theme) 跟着变
// 同时输出 --wot-color-theme-rgb 三元组（hex 转 "R, G, B"），供 rgba(var(--wot-color-theme-rgb), 0.x) 半透主题色用
function syncAccentColor() {
  const root = document.documentElement;
  const hex = settingStore.currentThemeColor.primary;
  root.style.setProperty('--zy-accent', hex);
  root.style.setProperty('--wot-color-theme', hex);
  // 形如 "232, 168, 56"，让 SCSS 写 rgba(var(--wot-color-theme-rgb), 0.12) 就能拿到主题色 12% 半透
  const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (m) {
    root.style.setProperty('--wot-color-theme-rgb', `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}`);
  }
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

:root {
  --zy-bg: #f5f5f5;
  --zy-bg-card: #ffffff;
  --zy-bg-card-hover: #f0f0f0;
  --zy-text: #1a1a2e;
  --zy-text-secondary: #6b6878;
  --zy-text-dim: #999;
  --zy-border: rgba(0, 0, 0, 0.06);
  --zy-accent: #e8a838;
  --wot-color-theme: #e8a838;
}
</style>
