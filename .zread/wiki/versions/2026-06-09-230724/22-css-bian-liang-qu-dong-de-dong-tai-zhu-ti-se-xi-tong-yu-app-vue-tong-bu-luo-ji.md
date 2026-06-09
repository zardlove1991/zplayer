zplayer 的动态主题色系统采用 **"Store 驱动 → App.vue 同步 → CSS 变量分发"** 的三层架构。用户在「我的」页面选择主题色后，Pinia Store 中的响应式状态发生变化，App.vue 中挂载的 `watch` 立刻捕获变更，将新的颜色值解析为 hex、RGB、暗色调等多种派生格式，通过 `document.documentElement.style.setProperty()` 注入 `:root` 上的 CSS 自定义属性。所有页面和组件无需感知数据来源，只需在自己的 `<style>` 中引用 `var(--zy-accent)` 等变量即可自动跟随主题切换。这套机制同时桥接了 **wot-design-uni** 组件库的 `--wot-color-theme` 系列变量，实现自定义 UI 和第三方组件库的主题统一。

Sources: [App.vue](src/App.vue#L1-L83), [setting.ts](src/stores/setting.ts#L1-L44), [useTheme.ts](src/composables/useTheme.ts#L1-L37)

## 系统架构全景

下面的 Mermaid 图展示了从用户操作到 CSS 变量生效的完整数据流。整个过程由 Vue 的响应式系统驱动，无需手动刷新或页面重载：

```mermaid
flowchart TB
    subgraph UI["用户交互层"]
        A["「我的」页面<br/>主题色选择 ActionSheet"]
    end

    subgraph Store["状态管理层 (Pinia + 持久化)"]
        B["useSettingStore<br/>themeColorValue: ref<'green'>"]
        C["themeColorOptions<br/>8 种预设色板"]
    end

    subgraph Bridge["Composable 桥接层"]
        D["useTheme()<br/>selectThemeColor → setThemeColor<br/>themeVars → wd-config-provider"]
    end

    subgraph Sync["App.vue 同步引擎"]
        E["watch(themeColorValue)<br/>{ immediate: true }"]
        F["syncAccentColor()<br/>hex → RGB 解析 → 6 个 CSS 变量"]
        G["syncNativeTabBarStyle()<br/>条件编译 APP-VUE"]
    end

    subgraph CSS["CSS 变量层 :root"]
        H["--zy-accent / --zy-accent-rgb<br/>--zy-accent-dark / --zy-accent-darker"]
        I["--wot-color-theme / --wot-color-theme-rgb"]
    end

    subgraph Consumers["消费者组件"]
        J["FilmCard, 首页, 详情页...<br/>var(--zy-accent)"]
        K["wot-design-uni 组件<br/>var(--wot-color-theme)"]
        L["原生 TabBar (APP-VUE)<br/>uni.setTabBarStyle"]
    end

    A -->|"selectThemeColor"| D
    D -->|"settingStore.setThemeColor"| B
    B -->|"themeColorValue 变化"| E
    C -->|"find option by value"| B
    E -->|"调用"| F
    E -->|"调用"| G
    F -->|"setProperty on :root"| H
    F -->|"setProperty on :root"| I
    G -->|"uni.setTabBarStyle"| L
    H -->|"CSS 继承"| J
    I -->|"wd-config-provider + CSS"| K

    style Sync fill:#e8f5e9,stroke:#4caf50
    style CSS fill:#fff3e0,stroke:#ff9800
    style Consumers fill:#e3f2fd,stroke:#2196f3
```

Sources: [App.vue](src/App.vue#L1-L51), [useTheme.ts](src/composables/useTheme.ts#L1-L36), [setting.ts](src/stores/setting.ts#L10-L43)

## 主题色数据源：Setting Store

主题色的数据源头是 [setting.ts](src/stores/setting.ts) 中定义的 Pinia Store。它包含三个核心部分：

**预设色板 `themeColorOptions`**：一个包含 8 种预设主题色的静态数组，每个选项携带 `name`（中文名）、`value`（标识符）和 `primary`（hex 色值）三个字段。这是系统唯一的颜色定义来源，所有下游逻辑（CSS 变量注入、UI 渲染）都从这个数组取值。

**响应式状态 `themeColorValue`**：存储当前选中主题色的 `value` 字符串（如 `'green'`），通过 Pinia 的 `persist: true` 配置自动持久化到 `uni.storage`，应用重启后自动恢复上一次的选择。

**计算属性 `currentThemeColor`**：基于 `themeColorValue` 从 `themeColorOptions` 中查找完整的 `ThemeColorOption` 对象，若匹配失败则回退到数组第一项（琥珀金），确保 UI 层始终能拿到完整的颜色信息。

| 属性 | 类型 | 用途 |
|---|---|---|
| `name` | `string` | 中文显示名，如「薄荷绿」 |
| `value` | `string` | 标识符，如 `'green'`，用于持久化和比较 |
| `primary` | `string` | 核心 hex 色值，如 `'#10b981'`，是 CSS 变量的数据源 |

Sources: [setting.ts](src/stores/setting.ts#L1-L44)

## useTheme Composable：UI 与 Store 的桥接层

[useTheme.ts](src/composables/useTheme.ts) 是连接 Setting Store 和页面 UI 的中间层 Composable。它封装了主题色选择弹窗的显示状态控制、当前颜色的计算属性，以及向 **wot-design-uni** 组件库传递主题变量的 `themeVars` 计算属性。

核心 API 如下：

| 返回值 | 类型 | 说明 |
|---|---|---|
| `currentThemeColor` | `ComputedRef<ThemeColorOption>` | 当前主题色的完整对象 |
| `themeVars` | `ComputedRef<{ colorTheme: string }>` | 为 `wd-config-provider` 准备的 props 对象 |
| `showThemeColorSheet` | `Ref<boolean>` | 控制主题色选择 ActionSheet 的显示/隐藏 |
| `themeColorOptions` | `ThemeColorOption[]` | 预设色板数组，直接透传供模板渲染 |
| `openThemeColorPicker()` | `() => void` | 打开选择弹窗 |
| `selectThemeColor()` | `(option) => void` | 选中某个颜色，调用 `setThemeColor` 并关闭弹窗 |

`themeVars` 的设计值得注意——它返回 `{ colorTheme: currentThemeColor.value.primary }`，这个对象会作为 `<wd-config-provider :theme-vars="themeVars">` 的 props 传入。wot-design-uni 的 ConfigProvider 内部会将 `colorTheme` 映射到 `--wot-color-theme` CSS 变量，从而驱动其所有子组件的主题色。但在 zplayer 中，App.vue 的 `syncAccentColor()` 也同时通过 `document.documentElement.style.setProperty('--wot-color-theme', hex)` 直接设置了同一个变量，形成了**双重保障**：ConfigProvider 通过 Vue 的组件 props 机制设置，而 App.vue 通过 DOM API 直接写入 `:root` inline style，确保无论组件层级如何，wot-design-uni 组件都能正确获取主题色。

Sources: [useTheme.ts](src/composables/useTheme.ts#L1-L37), [tabbar.vue](src/layouts/tabbar.vue#L1-L69)

## App.vue 同步引擎：CSS 变量的运行时注入

App.vue 是整个主题系统的**同步中枢**。它通过一个 `watch` 监听 `settingStore.themeColorValue` 的变化，配合 `{ immediate: true }` 确保应用首次加载时立刻执行一次同步。

### syncAccentColor：hex 解析与多维变量派生

`syncAccentColor()` 函数执行以下操作：

1. **hex 解析**：用正则 `/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i` 将 hex 色值拆解为 R、G、B 三个通道的十进制值
2. **RGB 派生**：生成 `"r, g, b"` 格式的字符串，用于 CSS 的 `rgba()` 函数调用
3. **暗色调派生**：通过将 RGB 各通道分别乘以 0.8 和 0.6 并四舍五入，生成 `accent-dark` 和 `accent-darker` 两个渐变色变体
4. **双命名空间注入**：同时设置 `--zy-*`（自有变量）和 `--wot-color-theme*`（组件库变量）两套 CSS 变量

注入的 6 个 CSS 变量清单如下：

| CSS 变量 | 示例值（薄荷绿） | 用途 |
|---|---|---|
| `--zy-accent` | `#10b981` | 直接使用：文字色、背景色、边框色 |
| `--zy-accent-rgb` | `16, 185, 129` | 配合 `rgba()` 使用：半透明叠加层、光晕效果 |
| `--zy-accent-dark` | `rgb(13, 148, 103)` | 渐变终点色：CTA 按钮渐变 |
| `--zy-accent-darker` | `rgb(10, 111, 77)` | 更深的渐变变体 |
| `--wot-color-theme` | `#10b981` | wot-design-uni 组件库主色 |
| `--wot-color-theme-rgb` | `16, 185, 129` | wot-design-uni 组件库半透明场景 |

Sources: [App.vue](src/App.vue#L14-L30)

### syncNativeTabBarStyle：原生 TabBar 背景同步

`syncNativeTabBarStyle()` 通过条件编译 `#ifdef APP-VUE` 只在原生 App 端执行，调用 `uni.setTabBarStyle({ backgroundColor: '#f5f5f5' })` 将原生 TabBar 的背景色锁定为页面背景色，避免出现白色横条与页面底色不协调的问题。在 H5 端由于使用自定义 TabBar（`<wd-tabbar>`），该函数不会执行。

Sources: [App.vue](src/App.vue#L32-L41)

## 静态变量与动态变量的分离策略

App.vue 的 `<style>` 块中，CSS 变量被明确划分为**静态**和**动态**两组，分别声明在不同的选择器上。这种分离不是随意为之，而是基于 uni-app 的渲染架构做出的精确设计决策。

### 静态变量：`:root, page` 双选择器

页面背景 `--zy-bg`、卡片背景 `--zy-bg-card`、文字色 `--zy-text` 等变量不会随主题切换而变化，因此同时声明在 `:root` 和 `page` 两个选择器下。在 uni-app 中，每个页面会被渲染在一个 `<page>` 元素内，这些元素共享 `:root` 的 CSS 继承。双选择器声明确保无论 CSS 解析顺序如何，这些静态变量都能稳定生效。

Sources: [App.vue](src/App.vue#L58-L69)

### 动态变量：仅 `:root`——一个关键的架构决策

动态主题色变量（`--zy-accent`、`--wot-color-theme` 等）**只在 `:root` 上声明**，并且有一条详细的源码注释解释了原因：

> 不能放 `page` —— CSS 规则 `page { --zy-accent }` 直接命中 `<page>` 元素，会覆盖从 `:root` 继承来的 JS inline style 值，导致主题切换不生效。

这个问题的根源在于 CSS 自定义属性的**继承 vs 直接匹配**机制。当 JS 通过 `document.documentElement.style.setProperty()` 设置 `:root` 上的 `--zy-accent` 时，`<page>` 元素通过 CSS 继承获得该值。但如果同时在 `<style>` 中写了 `page { --zy-accent: #10b981 }`，那么 `<page>` 元素上的 `--zy-accent` 会直接匹配这条 CSS 规则，而**直接匹配的优先级高于继承值**，导致 JS 设置的新值被样式表中的静态值覆盖，主题切换失效。

因此，动态变量的正确策略是：CSS 中只在 `:root` 声明默认值，运行时通过 JS 的 inline style 覆盖 `:root` 的值，`<page>` 元素通过继承自动获取最新值。

Sources: [App.vue](src/App.vue#L71-L81)

## 双命名空间设计：自有变量与组件库桥接

zplayer 的主题系统同时维护了两个 CSS 变量命名空间，这是一个精心设计的**桥接模式**：

```
--zy-accent ────────────→ 自有组件消费（FilmCard、首页、详情页...）
--wot-color-theme ───→ wot-design-uni 组件消费（Tab、TabBar、Switch...）
```

这两个命名空间由 `syncAccentColor()` 同步写入完全相同的 hex 值和 RGB 值，确保视觉一致性。`--zy-*` 前缀是 zplayer 自己的设计语言系统（zy = zplayer），而 `--wot-color-theme*` 是 wot-design-uni 组件库的官方约定。这种双命名空间设计的好处是：自有样式和第三方组件库的主题完全解耦，未来如果需要替换组件库，只需修改桥接逻辑，所有 `--zy-*` 消费者无需变动。

Sources: [App.vue](src/App.vue#L14-L30)

## 组件消费模式

组件层面消费主题 CSS 变量有三种典型模式，贯穿整个应用的样式代码：

### 模式一：直接引用——纯色场景

最常见的用法，直接将 CSS 变量作为属性值：

```scss
.brand-tag {
  color: var(--zy-accent);       // 文字色
  border: 1rpx solid var(--zy-accent);  // 边框色
}

.empty-action {
  background: var(--zy-accent);  // 背景色
}
```

### 模式二：RGB 透明度叠加——半透明场景

利用 `--zy-accent-rgb` 配合 `rgba()` 函数，实现主题色的半透明变体：

```scss
.pill {
  background: rgba(var(--zy-accent-rgb), 0.08);
  border: 1rpx solid rgba(var(--zy-accent-rgb), 0.12);
}

.play-cta {
  box-shadow: 0 8rpx 32rpx rgba(var(--zy-accent-rgb), 0.2);
}
```

### 模式三：渐变组合——CTA 按钮场景

组合使用 `--zy-accent` 和 `--zy-accent-dark` 创建渐变效果：

```scss
.play-cta {
  background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);
}
```

Sources: [detail/index.vue](src/pages-sub/detail/index.vue#L420-L465), [index/index.vue](src/pages/index/index.vue#L272-L280)

## 首屏同步与原生 TabBar 初始化

App.vue 的 `onLaunch` 生命周期钩子在应用启动时调用 `syncNativeTabBarStyle()`，这是为了解决一个具体的视觉问题：在 H5 平台上，原生 TabBar 的默认背景是白色，而页面底色是 `#f5f5f5`，如果不同步就会在首屏出现一条醒目的白色横条。`onLaunch` 确保在首帧渲染前就完成 TabBar 背景的设置，配合 `watch` 的 `{ immediate: true }` 确保 CSS 变量的首次注入也发生在应用启动的最早时机。

`syncNativeTabBarStyle()` 内部使用 `try-catch` 静默处理异常，因为 `uni.setTabBarStyle` 在 TabBar 尚未就绪时会抛出错误（例如页面跳转期间），而 `watch` 的后续触发会再次调用该函数完成补偿。

Sources: [App.vue](src/App.vue#L5-L8), [App.vue](src/App.vue#L32-L41)

## 完整的变量清单与分类

下表整理了 App.vue 中定义的全部 CSS 变量，按静态/动态和命名空间两个维度分类：

| 分类 | 变量名 | 默认值 | 作用域 |
|---|---|---|---|
| **静态 · 背景** | `--zy-bg` | `#f5f5f5` | `:root, page` |
| **静态 · 背景** | `--zy-bg-rgb` | `245, 245, 245` | `:root, page` |
| **静态 · 背景** | `--zy-bg-card` | `#ffffff` | `:root, page` |
| **静态 · 背景** | `--zy-bg-card-hover` | `#f0f0f0` | `:root, page` |
| **静态 · 文字** | `--zy-text` | `#1a1a2e` | `:root, page` |
| **静态 · 文字** | `--zy-text-secondary` | `#6b6878` | `:root, page` |
| **静态 · 文字** | `--zy-text-dim` | `#999` | `:root, page` |
| **静态 · 装饰** | `--zy-border` | `rgba(0, 0, 0, 0.06)` | `:root, page` |
| **动态 · 自有** | `--zy-accent` | `#10b981` | `:root` only |
| **动态 · 自有** | `--zy-accent-rgb` | `16, 185, 129` | `:root` only |
| **动态 · 自有** | `--zy-accent-dark` | `rgb(13, 148, 103)` | `:root` only |
| **动态 · 自有** | `--zy-accent-darker` | `rgb(10, 111, 77)` | `:root` only |
| **动态 · 桥接** | `--wot-color-theme` | `#10b981` | `:root` only |
| **动态 · 桥接** | `--wot-color-theme-rgb` | `16, 185, 129` | `:root` only |

Sources: [App.vue](src/App.vue#L53-L82)

## 延伸阅读

- [收藏、播放器设置、主题设置 Store 详解](13-shou-cang-bo-fang-qi-she-zhi-zhu-ti-she-zhi-store-xiang-jie)——深入了解 Setting Store 的完整结构和 Pinia 持久化配置
- [useTheme：主题色选择弹窗与 wot-design-uni 主题变量桥接](15-usetheme-zhu-ti-se-xuan-ze-dan-chuang-yu-wot-design-uni-zhu-ti-bian-liang-qiao-jie)——useTheme Composable 的完整 API 和与 ConfigProvider 的协作方式
- [双布局系统：自定义 TabBar 布局与默认透传布局](17-shuang-bu-ju-xi-tong-zi-ding-yi-tabbar-bu-ju-yu-mo-ren-tou-chuan-bu-ju)——TabBar 布局如何消费主题变量和 wot-design-uni 组件
- [UnoCSS 配置与 uni-app 的 attributify 模式使用](23-unocss-pei-zhi-yu-uni-app-de-attributify-mo-shi-shi-yong)——另一套样式基础设施与 CSS 变量的协作方式