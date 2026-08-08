import type { ThemeColorOption, ThemeMode } from '@zplayer/shared/video';
import { themeColorOptions, themeModeOptions, useSettingStore } from '@zplayer/shared/video';

/**
 * 系统深色偏好（模块级单例）：
 * - 优先用 window.matchMedia('(prefers-color-scheme: dark)')，H5 / APP webview 都可用；
 * - 兜底读 uni.getSystemInfoSync().theme（部分 APP 平台会返回系统主题）。
 */
const systemDark = ref(false);
let systemBound = false;

function readSystemDark(): boolean {
  let mqDark: boolean | null = null;
  try {
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq && typeof mq.matches === 'boolean') mqDark = mq.matches;
    }
  } catch {
    // matchMedia 不可用时走 uni 兜底
  }
  try {
    const info = uni.getSystemInfoSync() as { theme?: string };
    if (info.theme === 'dark') return true;
  } catch {
    // 忽略
  }
  return mqDark === true;
}

function bindSystemTheme() {
  if (systemBound) return;
  systemBound = true;
  systemDark.value = readSystemDark();
  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      systemDark.value = e.matches;
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', handler);
    else if (typeof mq.addListener === 'function') (mq as any).addListener(handler);
  }
  try {
    const uniAny = uni as any;
    if (typeof uniAny.onThemeChange === 'function') {
      uniAny.onThemeChange((res: { theme: string }) => {
        systemDark.value = res.theme === 'dark';
      });
    }
  } catch {
    // 忽略
  }
}

export function useTheme() {
  const settingStore = useSettingStore();
  const showThemeColorSheet = ref(false);
  const showThemeModeSheet = ref(false);

  bindSystemTheme();

  const currentThemeColor = computed(() => settingStore.currentThemeColor);

  /** 用户选择的模式：light | dark | system */
  const themeMode = computed<ThemeMode>(() => settingStore.themeMode);

  /** 实际生效的主题：light | dark（system 时跟随系统） */
  const theme = computed<'light' | 'dark'>(() => {
    if (settingStore.themeMode === 'system') return systemDark.value ? 'dark' : 'light';
    return settingStore.themeMode === 'dark' ? 'dark' : 'light';
  });

  const themeVars = computed(() => ({
    colorTheme: currentThemeColor.value.primary,
  }));

  function openThemeColorPicker() {
    showThemeColorSheet.value = true;
  }

  function closeThemeColorPicker() {
    showThemeColorSheet.value = false;
  }

  function selectThemeColor(option: ThemeColorOption) {
    settingStore.setThemeColor(option.value);
    closeThemeColorPicker();
  }

  function openThemeModePicker() {
    showThemeModeSheet.value = true;
  }

  function closeThemeModePicker() {
    showThemeModeSheet.value = false;
  }

  function selectThemeMode(mode: ThemeMode) {
    settingStore.setThemeMode(mode);
    closeThemeModePicker();
  }

  return {
    currentThemeColor,
    themeVars,
    theme,
    themeMode,
    themeModeOptions,
    showThemeColorSheet,
    showThemeModeSheet,
    themeColorOptions,
    openThemeColorPicker,
    closeThemeColorPicker,
    selectThemeColor,
    openThemeModePicker,
    closeThemeModePicker,
    selectThemeMode,
  };
}
