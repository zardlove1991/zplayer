import type { ThemeColorOption } from '@/stores/setting';
import { themeColorOptions, useSettingStore } from '@/stores/setting';

export function useTheme() {
  const settingStore = useSettingStore();
  const showThemeColorSheet = ref(false);

  const isDark = computed(() => settingStore.isDark);
  const currentThemeColor = computed(() => settingStore.currentThemeColor);

  const themeVars = computed(() => ({
    colorTheme: currentThemeColor.value.primary,
  }));

  function toggleTheme() {
    settingStore.setTheme(isDark.value ? 'light' : 'dark');
  }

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

  return {
    isDark,
    currentThemeColor,
    themeVars,
    showThemeColorSheet,
    themeColorOptions,
    toggleTheme,
    openThemeColorPicker,
    closeThemeColorPicker,
    selectThemeColor,
  };
}
