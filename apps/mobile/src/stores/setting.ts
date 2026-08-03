import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export interface ThemeColorOption {
  name: string;
  value: string;
  primary: string;
}

export const themeColorOptions: ThemeColorOption[] = [
  { name: '琥珀金', value: 'amber', primary: '#e8a838' },
  { name: '天空蓝', value: 'blue', primary: '#536dfe' },
  { name: '薄荷绿', value: 'green', primary: '#10b981' },
  { name: '活力橙', value: 'orange', primary: '#f97316' },
  { name: '樱花粉', value: 'pink', primary: '#ec4899' },
  { name: '紫罗兰', value: 'purple', primary: '#8b5cf6' },
  { name: '烈焰红', value: 'red', primary: '#ef4444' },
  { name: '青碧色', value: 'teal', primary: '#14b8a6' },
];

export const useSettingStore = defineStore(
  'setting',
  () => {
    const themeColorValue = ref('green');

    /** 仅 WiFi 下载开关（默认 ON）。ON 时：非 WiFi 点下载弹窗确认；下载中 WiFi→移动切换自动暂停。 */
    const wifiOnlyDownload = ref(true);

    const currentThemeColor = computed(
      () => themeColorOptions.find((c) => c.value === themeColorValue.value) || themeColorOptions[0],
    );

    function setThemeColor(value: string) {
      themeColorValue.value = value;
    }

    return {
      themeColorValue,
      wifiOnlyDownload,
      currentThemeColor,
      setThemeColor,
    };
  },
  {
    persist: true,
  },
);
