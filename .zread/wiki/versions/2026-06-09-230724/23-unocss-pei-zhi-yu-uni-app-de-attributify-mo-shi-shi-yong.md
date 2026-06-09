zplayer 在工程化层面引入了 UnoCSS 作为原子化 CSS 基础设施，通过 `@uni-helper/unocss-preset-uni` 预设桥接 uni-app 的平台约束，并以 `uno-` 前缀的 attributify 模式提供属性化写法。本文将从配置结构出发，深入解析每一项配置的工程意图、uni-app 平台下的兼容性考量，以及 attributify 模式的正确使用方式。当前版本的项目主要使用自定义 SCSS 类 + CSS 变量驱动样式，UnoCSS 作为**已就绪的原子化工具层**，可在任何页面按需启用。

Sources: [uno.config.ts](uno.config.ts#L1-L22), [main.ts](src/main.ts#L5)

## 配置文件全貌与加载机制

UnoCSS 在 zplayer 中的集成涉及两个关键文件：配置定义文件 `uno.config.ts` 和 Vite 插件注册。下面是完整的配置加载链路：

```mermaid
flowchart LR
    A["uno.config.ts<br/>定义 presets + transformers"] --> B["vite.config.ts<br/>动态 import UnoCSS 插件"]
    B --> C["Vite 构建管线<br/>扫描所有 .vue 模板"]
    C --> D["生成虚拟 uno.css"]
    D --> E["main.ts<br/>import 'uno.css'"]
    E --> F["运行时注入<br/>全局样式表"]
```

配置文件本身仅有 22 行，但每一行都承载了明确的工程决策：

```typescript
// uno.config.ts
import { presetUni } from '@uni-helper/unocss-preset-uni'
import {
  defineConfig,
  transformerDirectives,
  transformerVariantGroup,
} from 'unocss'

export default defineConfig({
  presets: [
    presetUni({
      attributify: {
        prefixedOnly: true,
        prefix: 'uno-',
      },
    }),
  ],
  transformers: [
    transformerDirectives(),
    transformerVariantGroup(),
  ],
})
```

Vite 侧通过动态 `import()` 加载 UnoCSS 插件，这一异步加载方式确保了插件在 uni-app 编译管线就绪后才注入，避免与其他 uni-helper 插件的执行顺序冲突。生成的虚拟 `uno.css` 在 `main.ts` 的第 5 行被全局导入，使得所有页面的构建产物自动包含所使用的原子化工具类。

Sources: [uno.config.ts](uno.config.ts#L1-L22), [vite.config.ts](vite.config.ts#L69-L104), [main.ts](src/main.ts#L5)

## presetUni：uni-app 平台的原子化 CSS 预设

`@uni-helper/unocss-preset-uni` 是 UnoCSS 官方生态中专为 uni-app 设计的预设，它在标准 UnoCSS 预设的基础上做了以下平台适配：

| 能力维度 | 标准 UnoCSS 预设 | presetUni 适配 |
|---------|---------------|---------------|
| 单位系统 | `rem` / `px` | 支持 `rpx`，匹配 uni-app 响应式规范 |
| 选择器格式 | 标准 CSS 选择器 | 兼容 uni-app 编译后的组件选择器 |
| `vw` 视口单位 | 直接输出 | 转换为 `rpx` 以保证跨端一致性 |
| attributify 模式 | 原生支持 | 针对 uni-app 自定义组件属性过滤做兼容处理 |

这个预设内部包含了 UnoCSS 的 `presetUno`（集成 Tailwind / Windi / Bootstrap 工具类的超集），因此开发者无需额外添加 `presetUno` 或 `presetWind`，一个 `presetUni` 即覆盖全部基础工具类。

Sources: [uno.config.ts](uno.config.ts#L1-L15), [package.json](package.json#L57)

## attributify 模式与 `uno-` 前缀的设计意图

attributify 模式允许将 CSS 工具类从 `class` 属性迁移到语义化的独立属性上。例如，传统写法 `<view class="text-red-500 bg-blue-200 p-4">` 可以改为 `<view text="red-500" bg="blue-200" p="4">`。然而在 uni-app 中，**直接使用无前缀的 attributify 会导致严重的属性冲突**。

### 为什么必须使用 `uno-` 前缀

uni-app 的自定义组件（如 `<wd-tab>`、`<z-paging>`、`<yb-video>`）接受大量业务属性（`name`、`title`、`type`、`size` 等）。如果 UnoCSS 的 attributify 不加前缀，像 `text="red"`、`bg="blue"` 这样的属性会与组件的既有 props 产生歧义——编译器无法判断一个 `text` 属性到底是 UnoCSS 的文本颜色指令还是组件的文本 prop。

配置中的两个关键参数解决了这个问题：

- **`prefixedOnly: true`**：启用「仅识别带前缀属性」模式，忽略所有无前缀的 attributify 属性
- **`prefix: 'uno-'`**：定义前缀字符串，所有 attributify 属性必须以 `uno-` 开头才被 UnoCSS 引擎识别

Sources: [uno.config.ts](uno.config.ts#L10-L14)

### attributify 模式使用对照

下表展示了从传统 class 写法到 `uno-` 前缀 attributify 写法的转换规则：

| 样式效果 | 传统 class 写法 | attributify 写法 |
|---------|---------------|-----------------|
| 文字红色 | `class="text-red-500"` | `uno-text="red-500"` |
| 背景色 | `class="bg-blue-200"` | `uno-bg="blue-200"` |
| 内边距 | `class="p-4"` | `uno-p="4"` |
| 弹性布局 | `class="flex items-center"` | `uno-flex` `uno-items="center"` |
| 字体大小 | `class="text-sm"` | `uno-text="sm"` |
| 圆角 | `class="rounded-lg"` | `uno-rounded="lg"` |
| 宽高 | `class="w-full h-10"` | `uno-w="full"` `uno-h="10"` |
| 网格 | `class="grid grid-cols-3"` | `uno-grid` `uno-grid="cols-3"` |

注意布尔型属性（如 `flex`、`grid`）只需写属性名即可：`<view uno-flex>` 等价于 `class="display: flex"`。

Sources: [uno.config.ts](uno.config.ts#L10-L14), [CLAUDE.md](CLAUDE.md#L127-L129)

### 实际示例：在 zplayer 页面中使用

假设在详情页的集数网格中想快速调整布局，可以用 attributify 替代部分内联样式。以 `src/pages-sub/detail/index.vue` 为例，原代码使用 SCSS class：

```html
<!-- 原始写法：SCSS class -->
<view class="eps-grid">
  <view class="ep" :class="{ history: ep.index === historyEpIndex }">
    <text class="ep-name">{{ ep.name }}</text>
  </view>
</view>
```

如果需要快速叠加一些布局微调，可以在保留原有 class 的同时添加 attributify 属性：

```html
<!-- 混合写法：SCSS class + attributify -->
<view class="eps-grid" uno-gap="2">
  <view class="ep" uno-rounded="md" :class="{ history: ep.index === historyEpIndex }">
    <text class="ep-name" uno-text="sm">{{ ep.name }}</text>
  </view>
</view>
```

两种写法可以安全共存——`class` 中的样式和 attributify 生成的样式会合并到同一个元素上。

Sources: [detail/index.vue](src/pages-sub/detail/index.vue#L277-L296)

## 两个 Transformer 的角色

配置中启用了两个 UnoCSS transformer，它们分别处理不同阶段的代码转换：

### transformerDirectives：在 SCSS 中使用 @apply

`transformerDirectives` 允许在 `<style>` 块或 CSS 文件中使用 UnoCSS 的指令语法。最核心的是 `@apply` 指令，它将原子化工具类内联到自定义选择器中：

```scss
.my-custom-btn {
  @apply flex items-center justify-center rounded-full;
  // 以下仍可使用传统 CSS 属性
  background: var(--zy-accent);
  color: white;
}
```

编译后，`@apply flex items-center justify-center rounded-full` 会被展开为对应的 CSS 声明。这种方式特别适合在 zplayer 已有的 SCSS 组件样式中**局部引入原子化能力**，而无需重构整个样式体系。

### transformerVariantGroup：变体分组语法

`transformerVariantGroup` 提供了一种括号分组语法，将同一变体下的多个工具类聚合书写，减少重复输入：

```html
<!-- 无分组：每个工具类都要重复 hover: 前缀 -->
<view class="hover:bg-gray-100 hover:text-gray-800 hover:scale-105">

<!-- 有分组：只写一次 hover: -->
<view class="hover:(bg-gray-100 text-gray-800 scale-105)">
```

这个 transformer 在复杂交互状态样式（如按钮的 hover / active / focus 状态组合）中能显著提升模板的可读性。

Sources: [uno.config.ts](uno.config.ts#L17-L20)

## 与现有样式体系的关系

zplayer 的样式架构采用**分层混合策略**，UnoCSS 作为其中一个工具层与现有体系协同工作。下面展示了各样式层之间的关系：

```mermaid
flowchart TB
    subgraph "样式层架构"
        A["CSS 变量层<br/>App.vue / uni.scss<br/>--zy-bg, --zy-accent 等"]
        B["SCSS 组件层<br/>各页面 <style lang='scss'><br/>自定义 class + CSS 变量引用"]
        C["UnoCSS 原子化层<br/>uno.config.ts<br/>工具类 + attributify"]
        D["组件库样式层<br/>wot-design-uni<br/>--wot-color-theme 变量桥接"]
    end
    A -->|"变量继承"| B
    A -->|"变量继承"| C
    C -->|"@apply 注入"| B
    A -->|"主题色同步"| D
```

当前项目中所有页面和组件的样式均使用 SCSS `<style lang="scss" scoped>` 块定义，通过 `var(--zy-*)` 系列变量引用主题色。UnoCSS 已配置完成并通过 `import 'uno.css'` 注入全局，但现有组件尚未使用原子化工具类。这意味着 UnoCSS 在当前阶段扮演的是**预留工具位**的角色——开发者可以在新页面或新组件中按需使用 attributify 或 `@apply`，与现有 SCSS 体系完全兼容。

Sources: [App.vue](src/App.vue#L53-L81), [uni.scss](src/uni.scss#L1-L23), [main.ts](src/main.ts#L5)

## 迁移策略与最佳实践

对于希望逐步引入 UnoCSS attributify 模式的开发者，以下是推荐的渐进式策略：

### 何时选择 attributify 而非 class

| 场景 | 推荐方式 | 理由 |
|------|---------|------|
| 一次性布局微调（间距、对齐） | attributify | 不必为一次性样式命名 class |
| 复杂交互状态组合（hover/focus/active） | class + `@apply` 或分组语法 | 集中管理状态样式更可维护 |
| 需要响应 CSS 变量的主题色 | SCSS class + `var()` | attributify 不支持直接引用自定义变量 |
| 高度复用的组件样式 | SCSS scoped class | 语义化命名更利于长期维护 |
| 快速原型 / 实验性布局 | attributify | 开发效率最高 |

### 属性名冲突规避清单

在 zplayer 中使用 attributify 时，需特别注意以下 `uno-` 前缀属性不要与 wot-design-uni 组件的 props 混淆。`prefixedOnly: true` 配置已经从机制上规避了冲突，但理解其工作原理有助于避免误用：

- `uno-text` ≠ wot 组件的 `title` / `label` props（前者是文本颜色/大小，后者是业务文本）
- `uno-bg` ≠ wot 组件的 `background` props（前者是背景色工具类，后者可能是组件背景配置）
- `uno-p` / `uno-m` ≠ wot 组件的 `padding` / `margin` props（如果有的话）

因为所有 attributify 属性都带 `uno-` 前缀，编译器可以精确区分它们和组件原生 props，不会产生歧义。

Sources: [uno.config.ts](uno.config.ts#L10-L14)

## 延伸阅读

本文聚焦于 UnoCSS 的配置层面与 attributify 模式的机制解析。如需了解 zplayer 样式体系中其他层面的设计，推荐按以下顺序继续阅读：

- **[CSS 变量驱动的动态主题色系统与 App.vue 同步逻辑](22-css-bian-liang-qu-dong-de-dong-tai-zhu-ti-se-xi-tong-yu-app-vue-tong-bu-luo-ji)**：理解 UnoCSS 之外的 CSS 变量主题架构
- **[Vite 构建管线：自动导入、组件注册与布局插件编排](26-vite-gou-jian-guan-xian-zi-dong-dao-ru-zu-jian-zhu-ce-yu-bu-ju-cha-jian-bian-pai)**：了解 UnoCSS 插件在 Vite 构建管线中的注册顺序
- **[条件编译指南：H5 与 APP-VUE 平台差异处理](24-tiao-jian-bian-yi-zhi-nan-h5-yu-app-vue-ping-tai-chai-yi-chu-li)**：跨平台样式差异的处理策略