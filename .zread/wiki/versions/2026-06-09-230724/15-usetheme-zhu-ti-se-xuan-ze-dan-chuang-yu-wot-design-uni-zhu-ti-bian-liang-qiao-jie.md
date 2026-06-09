**useTheme** 是 zplayer 主题系统的"视图胶水层"——它把底层 Store 的主题色数据，同时桥接到两条运行时通道：一条通过 **wot-design-uni 的 `ConfigProvider`** 让所有 UI 组件即时换肤，另一条通过 **App.vue 的 CSS 变量同步**让自定义样式也同步响应。对于刚接触本项目的开发者来说，理解 useTheme 的设计可以帮助你掌握"Composable 如何优雅地将 Store 数据映射为组件可用接口"这一 Vue 3 核心模式。

Sources: [useTheme.ts](src/composables/useTheme.ts#L1-L36), [setting.ts](src/stores/setting.ts#L1-L43)

## 整体架构：三层协作关系

useTheme 并不孤立存在，它与设置 Store、布局组件、页面 UI 共同构成了完整的主题切换链路。下面的 Mermaid 图展示了从用户点击到最终视觉生效的全链路：

```mermaid
flowchart LR
  subgraph Store层
    A["useSettingStore\nthemeColorValue (ref)\ncurrentThemeColor (computed)"]
  end

  subgraph Composable层
    B["useTheme()\ncurrentThemeColor (computed)\nthemeVars (computed)\nshowThemeColorSheet (ref)\nopen / close / select"]
  end

  subgraph 通道一__wot组件换肤
    C["tabbar.vue\n<wd-config-provider>\n:theme-vars='themeVars'"]
  end

  subgraph 通道二__CSS变量同步
    D["App.vue\nwatch → syncAccentColor()\n设置 :root CSS 变量"]
  end

  subgraph 视图层
    E["my/index.vue\n主题色设置行\nwd-action-sheet 弹窗"]
  end

  A -- "提供数据源" --> B
  E -- "openThemeColorPicker()\nselectThemeColor()" --> B
  B -- "setThemeColor()" --> A
  B -- "themeVars" --> C
  A -- "watch themeColorValue" --> D
```

**三条核心线索**值得你特别关注：

| 线索 | 起点 | 终点 | 作用 |
|------|------|------|------|
| **数据流** | `useSettingStore` | `useTheme` 的 computed 属性 | Store 持久化主题色值，Composable 响应式派生 |
| **wot 组件通道** | `useTheme.themeVars` | `<wd-config-provider :theme-vars>` | 覆盖 wot-design-uni 所有组件的主题色 |
| **CSS 变量通道** | `App.vue` 的 watcher | `document.documentElement.style` | 覆盖 `--zy-accent` 和 `--wot-color-theme` 两套 CSS 变量 |

Sources: [useTheme.ts](src/composables/useTheme.ts#L1-L36), [App.vue](src/App.vue#L1-L51), [tabbar.vue](src/layouts/tabbar.vue#L1-L69), [my/index.vue](src/pages/my/index.vue#L78-L100)

## 数据源头：ThemeColorOption 与 setting Store

一切主题数据都定义在 [setting.ts](src/stores/setting.ts) 中。首先是一个 **TypeScript 接口** `ThemeColorOption`，它描述了每个可选主题色的完整信息：

```ts
export interface ThemeColorOption {
  name: string;    // 显示名称，如 "薄荷绿"
  value: string;   // 标识符，如 "green"
  primary: string; // 十六进制主色值，如 "#10b981"
}
```

紧随其后的是一个 **预定义的静态数组** `themeColorOptions`，包含 8 种主题色：

| name | value | primary | 视觉效果 |
|------|-------|---------|----------|
| 琥珀金 | `amber` | `#e8a838` | 暖金色 |
| 天空蓝 | `blue` | `#536dfe` | 明亮蓝 |
| 薄荷绿 | `green` | `#10b981` | 清新绿（默认值） |
| 活力橙 | `orange` | `#f97316` | 鲜艳橙 |
| 樱花粉 | `pink` | `#ec4899` | 粉红色 |
| 紫罗兰 | `purple` | `#8b5cf6` | 梦幻紫 |
| 烈焰红 | `red` | `#ef4444` | 鲜明红 |
| 青碧色 | `teal` | `#14b8a6` | 蓝绿色 |

Store 使用 **Pinia 的 Setup Store** 语法，核心逻辑只有三部分：

1. **`themeColorValue`**：一个 `ref`，默认值为 `'green'`，存储当前选中主题色的标识符。
2. **`currentThemeColor`**：一个 `computed`，通过 `find` 从 `themeColorOptions` 数组中查找匹配的完整 `ThemeColorOption` 对象。如果找不到（理论上不应发生），则回退到数组的第一个元素。
3. **`setThemeColor(value)`**：一个普通函数，直接赋值 `themeColorValue.value = value`，触发 computed 的重新计算。

**持久化**是通过 `persist: true` 配置实现的——Pinia 持久化插件会自动将 `themeColorValue` 序列化到 `uni.setStorageSync`，下次启动时自动恢复。这意味着用户选择的薄荷绿，即使在 APP 完全关闭后也不会丢失。

Sources: [setting.ts](src/stores/setting.ts#L1-L43)

## useTheme 函数：接口设计与响应式映射

[useTheme.ts](src/composables/useTheme.ts) 的代码非常精简——仅 37 行，但它的设计体现了 Composable 的核心原则：**将 Store 数据封装为视图层可直接消费的响应式状态和操作方法**。

### 返回值一览

useTheme 返回 7 个成员，分为三组：

| 类别 | 成员 | 类型 | 用途 |
|------|------|------|------|
| **响应式状态** | `currentThemeColor` | `ComputedRef<ThemeColorOption>` | 当前选中的完整主题色对象（含 name / value / primary） |
| | `showThemeColorSheet` | `Ref<boolean>` | 控制主题色选择弹窗的显示/隐藏 |
| | `themeColorOptions` | `ThemeColorOption[]`（静态导入） | 8 种可选主题色的完整列表 |
| **wot 桥接** | `themeVars` | `ComputedRef<{ colorTheme: string }>` | 直接传给 `<wd-config-provider>` 的主题变量对象 |
| **操作方法** | `openThemeColorPicker()` | `() => void` | 打开选择弹窗 |
| | `closeThemeColorPicker()` | `() => void` | 关闭选择弹窗 |
| | `selectThemeColor(option)` | `(ThemeColorOption) => void` | 选择一个颜色并关闭弹窗 |

### 关键实现：themeVars 的映射逻辑

```ts
const themeVars = computed(() => ({
  colorTheme: currentThemeColor.value.primary,
}));
```

这一行是整个"桥接"的核心。wot-design-uni 的 `ConfigProvider` 组件接受一个 `themeVars` 对象，其中 key 对应 wot 的 **主题变量名**（去掉 `--wot-` 前缀），value 是新的 CSS 变量值。`colorTheme` 对应 wot 内部的 `--wot-color-theme`，也就是 wot 所有组件的主题色锚点。通过这个映射，当你选择"樱花粉"时，所有 wot 组件（按钮、TabBar、Switch 等）的强调色会即时变为 `#ec4899`。

### 关键实现：selectThemeColor 的流程

```ts
function selectThemeColor(option: ThemeColorOption) {
  settingStore.setThemeColor(option.value);
  closeThemeColorPicker();
}
```

这个函数做了两件事：(1) 将用户选择的 `option.value`（如 `'pink'`）写入 Store，触发 `currentThemeColor` computed 重新计算；(2) 关闭弹窗。注意它不需要手动更新 CSS 变量——那是 App.vue 中的 watcher 自动完成的，体现了职责分离。

Sources: [useTheme.ts](src/composables/useTheme.ts#L4-L36)

## 消费者一：tabbar 布局——wot 组件换肤通道

[tabbar.vue](src/layouts/tabbar.vue) 是 useTheme 最精简的消费者，它只取了 `themeVars` 一个返回值：

```vue
<script lang="ts" setup>
import { useTheme } from '@/composables/useTheme'
const { themeVars } = useTheme()
</script>

<template>
  <wd-config-provider :theme-vars="themeVars">
    <slot />
    <wd-tabbar ... >
      <wd-tabbar-item name="home" title="首页" icon="home" />
      ...
    </wd-tabbar>
  </wd-config-provider>
</template>
```

`<wd-config-provider>` 是 wot-design-uni 提供的**主题配置容器**，它的工作原理是：接收 `themeVars` 对象，将其转换为 CSS 自定义属性（如 `--wot-color-theme: #ec4899`），通过 Vue 的 `provide/inject` 机制向下传递给所有子组件。因为 tabbar 布局包裹了所有 Tab 页面（首页、收藏、直播、我的），这意味着**所有使用 tabbar 布局的页面中的 wot 组件都会自动响应主题色变化**。

需要注意的是，**default 布局**（用于子包页面如详情页、播放器页）并没有使用 `<wd-config-provider>`。这些页面中的 wot 组件依赖的是 App.vue 中通过 `document.documentElement.style` 直接设置的 `--wot-color-theme` CSS 变量。这就是为什么需要两条通道——`ConfigProvider` 走组件树的 provide/inject，CSS 变量走 DOM 树的级联继承，两者覆盖了不同的渲染场景。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L1-L69), [default.vue](src/layouts/default.vue#L1-L14)

## 消费者二："我的"页面——主题色选择弹窗 UI

[my/index.vue](src/pages/my/index.vue) 是 useTheme 最完整的消费者，它用到了返回值中的 **6 个成员**（除了 `themeVars`）。整个交互分为三个部分：

### 1. 设置行入口

```vue
<view class="setting-row" @tap="openThemeColorPicker">
  <text class="setting-label">主题色</text>
  <view class="setting-value">
    <view class="color-dot" :style="{ backgroundColor: currentThemeColor.primary }" />
    <text class="setting-val-text">{{ currentThemeColor.name }}</text>
    <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
  </view>
</view>
```

点击后调用 `openThemeColorPicker()`，将 `showThemeColorSheet` 设为 `true`。入口行同时展示了一个 **圆形色点**（`.color-dot`）和当前主题色的中文名称（如"薄荷绿"），让用户一眼看到当前生效的颜色。

### 2. ActionSheet 弹窗

```vue
<wd-action-sheet
  v-model="showThemeColorSheet"
  title="选择主题色"
  :close-on-click-action="true"
  @cancel="closeThemeColorPicker"
>
  <view class="theme-picker-list">
    <view v-for="option in themeColorOptions" :key="option.value"
      class="theme-picker-item" @tap="handleThemeColorSelect(option)">
      <view class="theme-picker-left">
        <view class="theme-color-dot" :style="{ backgroundColor: option.primary }" />
        <text class="theme-color-name">{{ option.name }}</text>
      </view>
      <wd-icon v-if="currentThemeColor.value === option.value"
        name="check" :color="option.primary" size="20px" />
    </view>
  </view>
</wd-action-sheet>
```

弹窗使用 wot 的 **ActionSheet** 组件作为容器，内容区域是一个自定义列表。每个列表项包含：左侧的 **圆形色点 + 颜色名称**，右侧的 **勾选图标**（仅当该选项为当前选中时显示）。这种"色点 + 名称 + 勾选标记"的模式是移动端主题选择器的主流 UI 模式。

### 3. 选择处理

```ts
function handleThemeColorSelect(option: ThemeColorOption) {
  selectThemeColor(option);
}
```

这里做了一层薄薄的包装，将模板中的 `@tap` 回调转发给 `selectThemeColor`。在实际业务中，这种包装看似多余，但它保持了 **模板不直接调用 Store 方法** 的架构约定——如果未来需要在选择后执行额外的副作用（如埋点统计、动画过渡），只需修改这一个包装函数即可。

Sources: [my/index.vue](src/pages/my/index.vue#L36-L43), [my/index.vue](src/pages/my/index.vue#L78-L100), [my/index.vue](src/pages/my/index.vue#L112-L158)

## 消费者三：App.vue——CSS 变量同步通道

App.vue 是主题系统的**第三个消费者**，但它并不使用 useTheme，而是直接访问 `useSettingStore`，因为它的职责是**在应用级别同步 CSS 变量**，不涉及弹窗 UI。

核心函数 `syncAccentColor()` 做了以下事情：

```ts
function syncAccentColor() {
  const hex = settingStore.currentThemeColor.primary  // 例如 "#ec4899"
  // 解析十六进制为 R, G, B 分量
  const r = parseInt(m[1], 16)  // 236
  const g = parseInt(m[2], 16)  // 72
  const b = parseInt(m[3], 16)  // 153

  const root = document.documentElement
  // 设置自定义主题变量
  root.style.setProperty('--zy-accent', hex)
  root.style.setProperty('--zy-accent-rgb', `${r}, ${g}, ${b}`)
  root.style.setProperty('--zy-accent-dark', `rgb(${Math.round(r * 0.8)}, ...)`)
  root.style.setProperty('--zy-accent-darker', `rgb(${Math.round(r * 0.6)}, ...)`)
  // 同步 wot-design-uni 的主题变量
  root.style.setProperty('--wot-color-theme', hex)
  root.style.setProperty('--wot-color-theme-rgb', `${r}, ${g}, ${b}`)
}
```

它一共设置了 **6 个 CSS 变量**，分为两套：

| CSS 变量 | 用途 | 使用场景 |
|----------|------|----------|
| `--zy-accent` | zplayer 自定义主题色 | 页面中所有 `var(--zy-accent)` 引用 |
| `--zy-accent-rgb` | 主题色的 RGB 分量（用于 `rgba()` 透明度） | 色点发光、背景半透明等 |
| `--zy-accent-dark` | 主题色的 80% 亮度变体 | 深色背景下的主题色 |
| `--zy-accent-darker` | 主题色的 60% 亮度变体 | 更深层级的强调色 |
| `--wot-color-theme` | wot-design-uni 组件库主题色 | 所有 wot 组件的强调色 |
| `--wot-color-theme-rgb` | wot 主题色 RGB 分量 | wot 组件内部的半透明效果 |

通过 `watch` 监听 `settingStore.themeColorValue` 的变化，并在 `{ immediate: true }` 选项下**首次加载时立即执行一次**，确保应用启动时 CSS 变量就与 Store 中的持久化值一致。

Sources: [App.vue](src/App.vue#L14-L30), [App.vue](src/App.vue#L43-L50)

## 两条通道为什么都需要

初学者可能会问：既然 App.vue 已经通过 CSS 变量设置了 `--wot-color-theme`，为什么还需要 `ConfigProvider` 的 `themeVars`？原因在于 wot-design-uni 的**两种变量注入机制**：

- **`ConfigProvider` 的 `themeVars`**：通过 Vue provide/inject 向下传递，组件内部以 CSS 自定义属性的形式引用。这种方式在 **tabbar 布局作用域内** 生效，覆盖更精确。
- **`document.documentElement.style`**：直接修改 `:root` 上的 CSS 变量。这种方式 **全局生效**，对不在 `ConfigProvider` 作用域内的页面（如使用 default 布局的子包页面）来说是唯一生效路径。

简单来说，`ConfigProvider` 管主包页面，CSS 变量管全应用兜底。两者同时存在确保了无论用户在哪个页面，主题色都能正确显示。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L54-L55), [App.vue](src/App.vue#L28-L29)

## 扩展指引：添加新的主题色

如果你需要添加一种新主题色（比如"深海蓝"），只需修改一个文件：

在 [setting.ts](src/stores/setting.ts) 的 `themeColorOptions` 数组末尾添加一个新对象：

```ts
{ name: '深海蓝', value: 'deepblue', primary: '#1e40af' },
```

**不需要修改其他任何文件**。useTheme 通过 Store 的 computed 自动派生，弹窗通过 `v-for` 遍历 `themeColorOptions` 自动渲染新选项，App.vue 的 watcher 自动同步新颜色到 CSS 变量。这就是数据驱动架构的优势——数据结构是唯一的"真相源"，所有 UI 和副作用都从它派生。

Sources: [setting.ts](src/stores/setting.ts#L10-L19)

## 延伸阅读

- 如果想了解 Store 层的完整设计（包括持久化配置），参见 [收藏、播放器设置、主题设置 Store 详解](13-shou-cang-bo-fang-qi-she-zhi-zhu-ti-she-zhi-store-xiang-jie)。
- 如果想深入了解 CSS 变量驱动的主题系统的实现细节（包括 App.vue 中的 `:root` vs `page` 选择器陷阱），参见 [CSS 变量驱动的动态主题色系统与 App.vue 同步逻辑](22-css-bian-liang-qu-dong-de-dong-tai-zhu-ti-se-xi-tong-yu-app-vue-tong-bu-luo-ji)。
- 如果想了解 useTheme 所在的 Composables 层的总体设计思想，参见 [useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng)。