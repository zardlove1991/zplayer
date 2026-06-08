<script setup lang="ts">
import { useSettingStore } from '@/stores/setting';
import { useSiteStore } from '@/stores/site';

onLaunch(() => {
  const siteStore = useSiteStore();
  siteStore.initDefaults();
});

const settingStore = useSettingStore();

function applyThemeVars() {
  // #ifdef H5
  const root = document.documentElement;
  if (settingStore.isDark) {
    root.style.setProperty('--zy-bg', '#0d0d12');
    root.style.setProperty('--zy-bg-card', '#1a1a26');
    root.style.setProperty('--zy-bg-card-hover', '#222233');
    root.style.setProperty('--zy-text', '#f0ece4');
    root.style.setProperty('--zy-text-dim', '#45434f');
    root.style.setProperty('--zy-border', 'rgba(255, 255, 255, 0.04)');
    // wot-design-uni dark overrides
    root.style.setProperty('--wot-tabs-nav-bg', '#0d0d12');
    root.classList.add('wot-theme-dark');
  } else {
    root.style.setProperty('--zy-bg', '#f5f5f5');
    root.style.setProperty('--zy-bg-card', '#ffffff');
    root.style.setProperty('--zy-bg-card-hover', '#f0f0f0');
    root.style.setProperty('--zy-text', '#1a1a2e');
    root.style.setProperty('--zy-text-dim', '#999');
    root.style.setProperty('--zy-border', 'rgba(0, 0, 0, 0.06)');
    root.style.setProperty('--wot-tabs-nav-bg', '#f5f5f5');
    root.classList.remove('wot-theme-dark');
  }
  root.style.setProperty('--zy-accent', settingStore.currentThemeColor.primary);
  root.style.setProperty('--wot-color-theme', settingStore.currentThemeColor.primary);
  // #endif
}

watch(
  () => [settingStore.theme, settingStore.themeColorValue] as const,
  () => applyThemeVars(),
  { immediate: true },
);
</script>
<!-- eslint-disable vue-scoped-css/enforce-style-type -->
<style lang="scss">
::-webkit-scrollbar {
  display: none;
}

:root {
  --zy-bg: #0d0d12;
  --zy-bg-card: #1a1a26;
  --zy-bg-card-hover: #222233;
  --zy-text: #f0ece4;
  --zy-text-secondary: #6b6878;
  --zy-text-dim: #45434f;
  --zy-border: rgba(255, 255, 255, 0.04);
  --zy-accent: #e8a838;
  --wot-color-theme: #e8a838;
  --wot-tabs-nav-bg: #0d0d12;
}
</style>
