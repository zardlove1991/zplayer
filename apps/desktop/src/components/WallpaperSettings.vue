<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { NIcon, useMessage } from 'naive-ui'
import { DownloadOutline } from '@vicons/ionicons5'
import { useSettingStore, wallpaperPresets } from '@zplayer/shared/video'

const settingStore = useSettingStore()
const message = useMessage()

const currentUrl = computed(() => settingStore.wallpaperUrl)
const hasWallpaper = computed(() => !!settingStore.wallpaperUrl)

const previewStyle = computed(() =>
  hasWallpaper.value ? { backgroundImage: `url("${currentUrl.value}")` } : {},
)

// === 壁纸分类 ===
interface WpItem { url: string; thumb: string; title: string }

const categories = [
  { key: 'bing', name: '必应每日' },
  { key: 'scenery', name: '风景精选' },
  { key: 'acg', name: '二次元' },
  { key: 'cosplay', name: 'Cosplay' },
  { key: 'beauty', name: '美女写真' },
  { key: 'sakai', name: '坂井泉水' },
  { key: 'custom', name: '自定义' },
] as const

type CatKey = (typeof categories)[number]['key']

const activeKey = ref<CatKey>('bing')
const items = ref<WpItem[]>([])
const loading = ref(false)
const error = ref(false)
const canRefresh = computed(() => !['scenery', 'custom'].includes(activeKey.value))
const categoryCache = new Map<CatKey, WpItem[]>()
const downloadingUrl = ref<string | null>(null)

const scenicItems: WpItem[] = wallpaperPresets.map(p => ({ url: p.url, thumb: p.thumb, title: p.name }))

async function switchCategory(key: CatKey) {
  activeKey.value = key
  error.value = false
  if (key === 'scenery') {
    items.value = scenicItems
    return
  }
  if (key === 'custom') {
    items.value = []
    return
  }
  const cached = categoryCache.get(key)
  if (cached) {
    items.value = cached
    return
  }
  await refreshCat()
}

async function refreshCat() {
  if (activeKey.value === 'scenery' || activeKey.value === 'custom') return
  loading.value = true
  error.value = false
  try {
    items.value = await loadActive()
    if (items.value.length > 0) {
      categoryCache.set(activeKey.value, items.value)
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

async function loadActive(): Promise<WpItem[]> {
  switch (activeKey.value) {
    case 'bing': return loadBing()
    case 'acg': return loadAcg()
    case 'cosplay': return loadLolicon({ r18: false, tag: 'Cosplay' })
    case 'beauty': return Promise.resolve(loadBeautySync())
    case 'sakai': return loadSakai()
    default: return []
  }
}

// 必应每日
async function loadBing(): Promise<WpItem[]> {
  const res = await fetch('https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN', { referrerPolicy: 'no-referrer' })
  const data = await res.json()
  const base = 'https://cn.bing.com'
  return (data.images || []).map((img: any) => ({
    title: (img.copyright || '').split('(')[0]?.trim() || img.title || '必应每日',
    url: base + img.url,
    // Bing 缩略图 URL 后缀格式：urlbase 不能用 &w=400&h=240（已废弃→404），
    // 必须用 _WIDTHxHEIGHT.jpg&rf=LaDigue_WIDTHxHEIGHT.jpg&pid=hp 格式
    thumb: `${base}${img.urlbase}_800x480.jpg&rf=LaDigue_800x480.jpg&pid=hp`,
  }))
}

// Lolicon 二次元 / Cosplay
interface LoliconOpts { r18?: boolean; tag?: string }
async function loadLolicon(opts: LoliconOpts = {}): Promise<WpItem[]> {
  const params = new URLSearchParams({ r18: opts.r18 ? '1' : '0', num: '12', size: 'original' })
  if (opts.tag) params.set('tag', opts.tag)
  // Referer 在 electron/main.js onBeforeSendHeaders 统一删除；no-referrer 作为渲染层双保险
  const res = await fetch(`https://api.lolicon.app/setu/v2?${params.toString()}`, { referrerPolicy: 'no-referrer' })
  if (!res.ok) throw new Error(`API 返回 ${res.status}`)
  const data = await res.json()
  if (data.error) throw new Error(data.error)
  if (!data.data || data.data.length === 0) throw new Error('暂无符合条件的图片')
  return data.data.map((item: any) => ({
    url: item.urls.original || item.urls.regular,
    thumb: item.urls.regular || item.urls.original,
    title: item.title || 'ACG',
  }))
}

// dmoe.cc 二次元补充（返回 JSON，imgurl 字段）
async function loadDmoe(count: number): Promise<WpItem[]> {
  const tasks = Array.from({ length: count }, () => fetchDmoe())
  const results = await Promise.allSettled(tasks)
  const list: WpItem[] = []
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) list.push(r.value)
  }
  return list
}

async function fetchDmoe(): Promise<WpItem | null> {
  const res = await fetch('https://www.dmoe.cc/random.php?return=json', { referrerPolicy: 'no-referrer' })
  if (!res.ok) return null
  const data = await res.json()
  if (!data.imgurl) return null
  return { url: data.imgurl, thumb: data.imgurl, title: 'ACG' }
}

// 二次元 — Lolicon 主力 + dmoe.cc 补充，合并去重取前 12
async function loadAcg(): Promise<WpItem[]> {
  const results = await Promise.allSettled([
    loadLolicon({ r18: false }),
    loadDmoe(6),
  ])
  let list: WpItem[] = []
  for (const r of results) {
    if (r.status === 'fulfilled') list.push(...r.value)
  }
  const seen = new Set<string>()
  list = list.filter(wp => {
    if (seen.has(wp.url)) return false
    seen.add(wp.url)
    return true
  })
  return list.slice(0, 12)
}

// 美女写真 — imgapi.cn 直出图片，每个 URL 随机返回不同图片
function loadBeautySync(): WpItem[] {
  return Array.from({ length: 12 }, () => {
    const id = Math.random().toString(36).slice(2, 10)
    const url = `https://imgapi.cn/api.php?zd=meinv&so=meinv&_=${id}`
    return { url, thumb: url, title: '美女' }
  })
}

// 坂井泉水 — Bing 图片搜索壁纸尺寸，解析 HTML 中的 murl 原图直链
async function loadSakai(): Promise<WpItem[]> {
  const q = encodeURIComponent('坂井泉水')
  const res = await fetch(
    `https://cn.bing.com/images/async?q=${q}&first=0&count=24&qft=+filterui:imagesize-wallpaper&mmasync=1`,
    { referrerPolicy: 'no-referrer' },
  )
  if (!res.ok) throw new Error(`Bing 搜索返回 ${res.status}`)
  const html = await res.text()
  const urls: string[] = []
  const re = /murl&quot;:&quot;(.*?)&quot;/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && urls.length < 12) {
    const raw = m[1].replace(/&amp;/g, '&').replace(/\\u0026/g, '&')
    const url = raw.replace(/^http:\/\//, 'https://')
    if (url.startsWith('https://') && !urls.includes(url)) urls.push(url)
  }
  if (urls.length === 0) throw new Error('未搜索到坂井泉水图片')
  return urls.map(url => ({ url, thumb: url, title: '坂井泉水' }))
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
async function downloadWallpaper(wp: WpItem) {
  if (downloadingUrl.value) return
  downloadingUrl.value = wp.url
  try {
    const api = (window as any).electronAPI
    if (!api?.invoke) throw new Error('当前环境不支持本地下载')
    const result = await api.invoke('wallpaper-download', { url: wp.url, title: wp.title })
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
  box-shadow: 0 2px 10px var(--accent-glow);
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
  box-shadow: 0 0 0 2px var(--bg-base), 0 0 12px var(--accent-glow);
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
