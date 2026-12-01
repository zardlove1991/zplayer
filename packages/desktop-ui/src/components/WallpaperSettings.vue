<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { NIcon, useMessage } from 'naive-ui'
import { DownloadOutline } from '@vicons/ionicons5'
import { useSettingStore } from '@zplayer/shared/video'
import {
  getWallpaperCategories,
  getWallpaperProvider,
  type WallpaperCategory,
  type WallpaperItem,
} from '@zplayer/shared/wallpaper'
import { getDesktopPlatform } from '@/platform/current'

const settingStore = useSettingStore()
const message = useMessage()

const currentUrl = computed(() => settingStore.wallpaperUrl)
const hasWallpaper = computed(() => !!settingStore.wallpaperUrl)

const previewStyle = computed(() =>
  hasWallpaper.value ? { backgroundImage: `url("${currentUrl.value}")` } : {},
)

// === 分类（Provider 驱动，可插拔） ===
const categories = ref<WallpaperCategory[]>([
  ...getWallpaperCategories(),
  // 自定义不是 Provider，组件内特殊处理
  { key: 'custom', name: '自定义', searchable: false, refreshable: false },
])

const activeKey = ref<string>('bing')
const activeCategory = computed(() => categories.value.find(c => c.key === activeKey.value))
const canSearch = computed(() => !!activeCategory.value?.searchable)
const canRefresh = computed(() => !!activeCategory.value?.refreshable)

const items = ref<WallpaperItem[]>([])
const loading = ref(false)
const error = ref(false)
const downloadingUrl = ref<string | null>(null)

// 关键词搜索（searchable provider 显示搜索框）
const keyword = ref('')
const searchInput = ref('')
let searchTimer: ReturnType<typeof setTimeout> | null = null

// 缓存：key = providerKey + '::' + keyword
const categoryCache = new Map<string, WallpaperItem[]>()

function cacheKey(key: string, kw: string) {
  return `${key}::${kw}`
}

async function switchCategory(key: string) {
  if (searchTimer) clearTimeout(searchTimer)
  activeKey.value = key
  error.value = false
  const cat = categories.value.find(c => c.key === key)
  keyword.value = cat?.defaultKeyword || ''
  searchInput.value = keyword.value
  if (key === 'custom') {
    items.value = []
    return
  }
  await loadActive(false)
}

async function loadActive(force: boolean) {
  const provider = getWallpaperProvider(activeKey.value)
  if (!provider) {
    items.value = []
    return
  }
  const ck = cacheKey(activeKey.value, keyword.value.trim())
  const cached = categoryCache.get(ck)
  if (!force && cached) {
    items.value = cached
    return
  }
  await refreshCat()
}

async function refreshCat() {
  const provider = getWallpaperProvider(activeKey.value)
  if (!provider || activeKey.value === 'custom') return
  loading.value = true
  error.value = false
  try {
    const list = await provider.fetch(keyword.value.trim())
    items.value = list
    if (list.length > 0) {
      categoryCache.set(cacheKey(activeKey.value, keyword.value.trim()), list)
    } else {
      error.value = true
    }
  } catch (e) {
    console.warn('[wallpaper] load error:', e)
    error.value = true
    items.value = []
  } finally {
    loading.value = false
  }
}

// 搜索框输入防抖（400ms），回车/点按钮立即搜索
function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    keyword.value = searchInput.value.trim()
    void loadActive(true)
  }, 400)
}

function onSearchNow() {
  if (searchTimer) clearTimeout(searchTimer)
  keyword.value = searchInput.value.trim()
  void loadActive(true)
}

onMounted(() => { void switchCategory('bing') })

// ── 随机一换（风景） ──
function applyRandom() {
  settingStore.setWallpaper(`https://picsum.photos/1920/1080?r=${Date.now()}`)
}

// ── 自定义链接 ──
const customUrl = ref('')
function applyCustom() {
  const url = customUrl.value.trim()
  if (!url) return
  settingStore.setWallpaper(url)
  message.success('壁纸已应用')
}

function applyWallpaper(url: string) {
  settingStore.setWallpaper(url)
}

// ── 下载到本地（Electron IPC） ──
async function downloadWallpaper(wp: WallpaperItem) {
  if (downloadingUrl.value) return
  downloadingUrl.value = wp.url
  try {
    if (!getDesktopPlatform().capabilities.legacyServices && !getDesktopPlatform().capabilities.localFiles) throw new Error('当前环境不支持本地下载')
    const result = await getDesktopPlatform().legacy.invoke<{ canceled?: boolean }>('wallpaper-download', { url: wp.url, title: wp.title })
    if (result?.canceled) return
    message.success('壁纸已保存到本地')
  } catch (e: any) {
    message.error(e?.message || '下载失败')
  } finally {
    downloadingUrl.value = null
  }
}

function clearWallpaper() {
  settingStore.clearWallpaper()
  message.success('已关闭壁纸')
}

function thumbStyle(url: string) {
  return { backgroundImage: `url("${url}")` }
}

function fmtPx(v: number) { return `${v}px` }
function fmtPct(v: number) { return `${v}%` }

function onBlurChange(v: number | number[]) {
  settingStore.wallpaperBlur = Array.isArray(v) ? v[0] : v
}

function onMaskChange(v: number | number[]) {
  const n = Array.isArray(v) ? v[0] : v
  settingStore.wallpaperMask = n / 100
}
</script>

<template>
  <div class="wp-settings">
    <!-- 标题随整合搬入组件（2026-11-20）：原 Settings.vue 内联 wrapper 提供 h2，
         入 appearance-home hub 后由组件自带，视觉不变 -->
    <h2 class="rz-panel-title font-display">壁纸</h2>
    <!-- 当前壁纸状态 -->
    <section class="setting-section">
      <div class="wp-status">
        <div class="wp-preview" :style="previewStyle">
          <span v-if="!hasWallpaper" class="wp-preview-empty">无壁纸</span>
        </div>
        <div class="wp-status-info">
          <span class="wp-status-label">{{ hasWallpaper ? '壁纸已启用' : '未设置壁纸' }}</span>
          <n-button v-if="hasWallpaper" size="small" type="error" ghost @click="clearWallpaper">关闭壁纸</n-button>
        </div>
      </div>
    </section>

    <!-- 分类切换 -->
    <section class="setting-section">
      <div class="cat-bar">
        <button
          v-for="cat in categories"
          :key="cat.key"
          class="cat-btn"
          :class="{ active: activeKey === cat.key }"
          @click="switchCategory(cat.key)"
        >{{ cat.name }}</button>
        <button
          v-if="canRefresh"
          class="cat-refresh"
          :disabled="loading"
          @click="refreshCat"
        >再来一批</button>
      </div>

      <!-- 关键词搜索（可搜索分类） -->
      <div v-if="canSearch" class="wp-search-row">
        <input
          v-model="searchInput"
          class="wp-input"
          :placeholder="activeCategory?.searchHint || '输入关键词搜索，留空为随机'"
          @input="onSearchInput"
          @keydown.enter="onSearchNow"
        />
        <n-button size="small" type="primary" ghost :disabled="loading" @click="onSearchNow">搜索</n-button>
      </div>
    </section>

    <!-- 壁纸网格 / 自定义 -->
    <section class="setting-section">
      <!-- 自定义分类 -->
      <template v-if="activeKey === 'custom'">
        <div class="wp-custom">
          <input v-model="customUrl" class="wp-input" placeholder="粘贴图片 URL（https://…）" @keydown.enter="applyCustom" />
          <n-button type="primary" @click="applyCustom">应用</n-button>
        </div>
        <div class="wp-tips-row">
          <span class="wp-tips">支持任意在线图片 URL，例如壁纸站、相册直链</span>
          <n-button size="small" tertiary @click="applyRandom">随机一张风景图</n-button>
        </div>
      </template>

      <!-- API / 预设 分类 -->
      <template v-else>
        <div v-if="error" class="wp-hint">加载失败，点"再来一批"重试或换其他分类</div>
        <div v-else class="wp-grid">
          <div
            v-for="(wp, idx) in items"
            :key="wp.url + '-' + idx"
            class="wp-thumb"
            :class="{ active: currentUrl === wp.url }"
            :style="thumbStyle(wp.thumb)"
            :title="wp.title"
            @click="applyWallpaper(wp.url)"
          >
            <button
              class="wp-dl"
              :disabled="!!downloadingUrl"
              :title="wp.title ? '下载：' + wp.title : '下载到本地'"
              @click.stop="downloadWallpaper(wp)"
            >
              <n-icon size="15"><DownloadOutline /></n-icon>
            </button>
          </div>
          <template v-if="loading">
            <div v-for="i in 12" :key="`skel-${i}`" class="wp-thumb nv-skel"></div>
          </template>
        </div>
      </template>
    </section>

    <!-- 效果调节 -->
    <section class="setting-section">
      <h3 class="section-title">效果调节</h3>
      <div class="wp-slider-row">
        <span class="wp-slider-label">背景模糊</span>
        <n-slider :value="settingStore.wallpaperBlur" :min="0" :max="20" :step="1"
          :format-tooltip="fmtPx"
          @update:value="onBlurChange" style="max-width: 240px" />
        <span class="wp-slider-val">{{ settingStore.wallpaperBlur }}px</span>
      </div>
      <div class="wp-slider-row">
        <span class="wp-slider-label">暗色遮罩</span>
        <n-slider :value="Math.round(settingStore.wallpaperMask * 100)" :min="0" :max="90" :step="5"
          :format-tooltip="fmtPct"
          @update:value="onMaskChange" style="max-width: 240px" />
        <span class="wp-slider-val">{{ Math.round(settingStore.wallpaperMask * 100) }}%</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.wp-settings { padding: 4px 8px; }

.setting-section { margin-bottom: 24px; }
.section-title {
  font-size: 15px; font-weight: 600; color: var(--text-secondary);
  margin: 0 0 14px; letter-spacing: -0.01em;
  display: flex; align-items: center; gap: 8px;
}

.wp-hint { font-size: 12px; color: var(--text-muted); padding: 12px 0; }

/* 当前壁纸状态 */
.wp-status { display: flex; align-items: center; gap: 16px; }
.wp-preview {
  width: 160px; height: 90px;
  border-radius: var(--radius-md);
  background-size: cover; background-position: center;
  border: 1px solid var(--border);
  flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.wp-preview-empty { font-size: 12px; color: var(--text-muted); }
.wp-status-info { display: flex; flex-direction: column; gap: 10px; }
.wp-status-label { font-size: 13px; color: var(--text-primary); }

/* 分类切换栏 */
.cat-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.cat-btn {
  padding: 6px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px; font-weight: 500;
  font-family: var(--font-body);
  cursor: pointer;
  transition: all 0.15s;
}
.cat-btn:hover { border-color: var(--border-hover); color: var(--text-primary); background: var(--bg-hover); }
.cat-btn.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent),
    0 2px 8px color-mix(in oklab, var(--accent) 22%, transparent);
}
.cat-refresh {
  padding: 6px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px; font-weight: 500;
  font-family: var(--font-body);
  cursor: pointer;
  transition: all 0.15s;
  margin-left: auto;
}
.cat-refresh:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.cat-refresh:disabled { opacity: 0.5; cursor: not-allowed; }

/* 关键词搜索 */
.wp-search-row {
  display: flex;
  gap: 8px;
  margin-top: 12px;
  align-items: center;
}
.wp-search-row .wp-input { flex: 1; }

/* 壁纸网格 */
.wp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 10px;
}
.wp-thumb {
  position: relative;
  aspect-ratio: 16 / 10;
  border-radius: var(--radius-md);
  background-size: cover;
  background-position: center;
  cursor: pointer;
  border: 2px solid transparent;
  transition: transform 0.15s, border-color 0.15s, box-shadow 0.15s;
}
.wp-thumb:hover { transform: scale(1.03); border-color: var(--border-hover); }
.wp-thumb.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--bg-base),
    inset 0 0 0 1px color-mix(in oklab, var(--accent) 35%, transparent),
    0 2px 8px color-mix(in oklab, var(--accent) 18%, transparent);
}

/* 下载按钮：hover 缩略图时淡入 */
.wp-dl {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.35);
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transform: translateY(-2px);
  transition: opacity 0.15s, transform 0.15s, background 0.15s;
}
.wp-thumb:hover .wp-dl {
  opacity: 1;
  transform: translateY(0);
}
.wp-dl:hover:not(:disabled) {
  background: var(--accent);
  border-color: var(--accent);
}
.wp-dl:disabled {
  opacity: 0.55;
  cursor: wait;
}

/* 自定义链接 */
.wp-custom { display: flex; gap: 8px; }
.wp-input {
  flex: 1;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-size: 13px;
  font-family: var(--font-body);
  outline: none;
  transition: border-color 0.15s;
}
.wp-input:focus { border-color: var(--accent); }
.wp-input::placeholder { color: var(--text-muted); }

.wp-tips-row { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; gap: 12px; }
.wp-tips { font-size: 12px; color: var(--text-muted); }

/* 效果滑块 */
.wp-slider-row {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 0;
}
.wp-slider-label { font-size: 13px; color: var(--text-primary); width: 72px; flex-shrink: 0; }
.wp-slider-val { font-size: 12px; color: var(--text-secondary); width: 36px; text-align: right; flex-shrink: 0; }
</style>