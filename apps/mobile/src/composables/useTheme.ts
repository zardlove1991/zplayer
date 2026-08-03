import type { ThemeColorOption } from '@zplayer/shared/video';
import { themeColorOptions, useSettingStore } from '@zplayer/shared/video';

export function useTheme() {
  const settingStore = useSettingStore();
  const showThemeColorSheet = ref(false);

  const currentThemeColor = computed(() => settingStore.currentThemeColor);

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

  return {
    currentThemeColor,
    themeVars,
    showThemeColorSheet,
    themeColorOptions,
    openThemeColorPicker,
    closeThemeColorPicker,
    selectThemeColor,
  };
}
