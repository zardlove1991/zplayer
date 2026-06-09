`createAdapter` 工厂函数是 zplayer 适配器系统的**中枢分发节点**——它接收一个站点配置对象，根据其 `type` 字段路由到七种具体的 CMS 适配器实现之一，完成从"配置数据"到"可调用适配器实例"的一步转化。本文聚焦于工厂函数自身的分发逻辑、参数预处理策略、与上游消费方的协作关系，以及由此产生的设计约束与扩展要点。

Sources: [factory.ts](src/adapters/factory.ts#L1-L32), [types.ts](src/adapters/types.ts#L1-L50)

## 工厂函数总览：一个 switch-case 驱动的分发器

工厂函数 `createAdapter` 的完整签名是 `(site: Site) => ICmsAdapter`。它采用经典的**简单工厂模式（Simple Factory）**——一个纯函数内嵌 `switch` 语句，以 `site.type` 联合类型的每一个字面量值作为 case 分支，将站点配置分发到对应的适配器构造函数。整个函数仅有 31 行，没有状态、没有缓存、没有副作用，每次调用都返回一个新的适配器实例。

这种设计意味着**适配器的生命周期完全由调用方管理**。工厂只负责"创建"这一个职责，不负责实例的复用、销毁或注册。在 zplayer 的实际运行中，`useSource` composable 通过 Vue 的 `computed` 属性包裹 `createAdapter` 调用，使得适配器实例随 `currentSite` 的变化而响应式重建——这种"无状态工厂 + 响应式消费"的组合构成了适配器系统最核心的运行时模型。

Sources: [factory.ts](src/adapters/factory.ts#L11-L31), [useSource.ts](src/composables/useSource.ts#L9-L16)

## 分发映射表：七种类型到七种适配器的精确路由

下表展示了 `switch` 语句中每个分支的完整映射关系，包括工厂对 `site.ext` 的差异化预处理逻辑：

| `site.type` 值 | 目标适配器类 | 构造参数 | `ext` 处理方式 |
|---|---|---|---|
| `'t0'` | `T0XmlAdapter` | `(url)` | **不传递** ext |
| `'t1'` | `T1JsonAdapter` | `(url, { playUrl, categories })` | 从 `ext` 中提取 `playUrl` 和 `categories` 两个字段 |
| `'t3-alist'` | `T3AlistAdapter` | `(url, { ext })` | `JSON.stringify(site.ext)` 后整体传递 |
| `'t3-appys-v2'` | `T3AppYsV2Adapter` | `(url, { ext })` | `JSON.stringify(site.ext)` 后整体传递 |
| `'t4-catvod'` | `T4CatvodAdapter` | `(url)` | **不传递** ext |
| `'t4-drpyjs0'` | `T4DrpyJs0Adapter` | `(url)` | **不传递** ext |
| `'t4-drpys'` | `T4DrpysAdapter` | `(url, { ext })` | `JSON.stringify(site.ext)` 后整体传递 |

值得注意的是，这里存在**三种不同的 ext 处理策略**。第一种是完全忽略（t0、t4-catvod、t4-drpyjs0），这些适配器只依赖 URL 就能工作；第二种是选择性提取（t1），工厂从 `ext` 对象中精准取出 `playUrl` 和 `categories`；第三种是整体序列化传递（t3-alist、t3-appys-v2、t4-drpys），将整个 `ext` 对象序列化为字符串后作为配置传入。

Sources: [factory.ts](src/adapters/factory.ts#L11-L31), [site.ts](src/stores/site.ts#L4-L11)

## 参数预处理：从 Site 到构造函数的转换桥梁

工厂函数的**第 12 行**是一条关键的预处理语句：`const ext = site.ext ? JSON.stringify(site.ext) : ''`。这行代码将 `Site` 接口中定义为 `Record<string, any>` 的可选 `ext` 字段，统一序列化为字符串。这一步骤揭示了一个重要的架构事实：**Site 的 `ext` 是结构化对象，而适配器接收到的 `ext` 是字符串**——对象到字符串的转换发生在工厂内部，而非适配器内部。

对于 `t1` 类型的特殊处理更为精细。工厂直接访问 `site.ext?.playUrl` 和 `site.ext?.categories`，并在字段缺失时提供默认值（空字符串和 undefined）：

```typescript
case 't1':
  return new T1JsonAdapter(site.url, {
    playUrl: site.ext?.playUrl || '',
    categories: site.ext?.categories
  })
```

这种设计使 `T1JsonAdapter` 的构造函数保持简洁——它只需要接收解构好的配置项，而不需要自行解析 `ext` 对象。但这也意味着，如果未来 t1 类型需要支持更多 `ext` 字段，**工厂函数本身需要同步修改**，这是简单工厂模式固有的开闭原则妥协。

Sources: [factory.ts](src/adapters/factory.ts#L12-L18), [t1-json.ts](src/adapters/t1-json.ts#L10-L14)

## 类型约束体系：Site.type 与 switch 的联动

`Site` 接口在 `src/stores/site.ts` 中将 `type` 字段定义为严格的字符串联合类型：`'t0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod'`。这个联合类型直接约束了工厂函数 `switch` 语句的可选分支——TypeScript 编译器能够进行**穷尽性检查（exhaustiveness check）**，确保所有合法的 `type` 值都有对应的 case 分支。

工厂的 `default` 分支处理两种情况：一是 `site.type` 为 `undefined` 或空字符串（虽然联合类型不允许，但运行时数据可能来自用户输入或外部导入）；二是未来新增的、尚未被工厂支持的类型。该分支抛出 `Error('Unsupported adapter type: ${site.type}')`，以明确的错误信息终止流程，而非静默返回 `null`——这是一个有意的设计决策，确保未适配的类型在调用链最早期被暴露。

Sources: [site.ts](src/stores/site.ts#L8), [factory.ts](src/adapters/factory.ts#L28-L30)

## 运行时流程：从 Site Store 到适配器实例

下图展示了用户切换站点时，从 Store 到工厂再到适配器实例的完整创建链路：

```mermaid
sequenceDiagram
    participant User as 用户操作
    participant Store as Site Store
    participant Composable as useSource
    participant Factory as createAdapter
    participant Adapter as 具体适配器实例

    User->>Store: setCurrentSite(id)
    Store-->>Store: currentSite computed 更新
    Store->>Composable: 触发 currentAdapter computed 重算
    Composable->>Factory: createAdapter(site)
    Factory->>Factory: 预处理 ext (JSON.stringify)
    Factory->>Factory: switch(site.type) 分发
    Factory->>Adapter: new XxxAdapter(url, options)
    Adapter-->>Factory: 返回 ICmsAdapter 实例
    Factory-->>Composable: 返回 ICmsAdapter 实例
    Composable-->>Composable: currentAdapter 更新完成
```

`useSource` composable 是工厂函数的唯一直接消费方。它暴露两个创建路径：`currentAdapter` 是一个响应式 computed 属性，自动跟随 `currentSite` 变化；`getAdapter(siteId?)` 则是一个命令式方法，允许为任意站点（不仅限于当前站点）创建适配器。两个路径都在内部用 `try-catch` 包裹 `createAdapter` 调用，将工厂抛出的异常降级为 `null` 返回值——这种防御性处理确保了即使站点配置异常，UI 层也不会崩溃。

Sources: [useSource.ts](src/composables/useSource.ts#L1-L36), [factory.ts](src/adapters/factory.ts#L11-L31)

## 设计特征与约束分析

工厂函数采用了**最小化抽象**的策略——不使用注册表、不使用反射、不使用依赖注入容器。这种选择带来了两方面的影响：

**优势方面**，代码可读性极高。开发者打开 `factory.ts`，31 行代码即可完整理解所有站点类型到适配器的映射关系和参数传递逻辑。调试时可以直接在 switch 分支打断点，无需追踪复杂的注册或解析流程。新增适配器类型只需三步：在 `Site.type` 联合类型中添加新字面量，在 `switch` 中添加新 case，实现对应的适配器类。

**约束方面**，工厂函数与所有七种适配器形成了**编译期硬依赖**——顶部的七行 `import` 语句意味着无论运行时实际使用哪种适配器，所有七种适配器的代码都会被打包。对于当前仅七种适配器的规模，这不是问题；但如果适配器数量持续增长，可能需要考虑动态导入（dynamic import）或注册表模式来优化包体积。此外，每种适配器构造函数的参数签名各不相同，工厂需要为每个分支编写定制化的参数映射代码，这使得工厂的修改频率与适配器的增删变化耦合在一起。

Sources: [factory.ts](src/adapters/factory.ts#L1-L10)

## 防御性编程：工厂之外的容错层

工厂函数本身不做 null 检查或参数验证——它假设传入的 `site` 对象一定包含合法的 `url` 和 `type`。这个假设的可靠性由上游保证：`Site` 接口定义 `url` 和 `type` 为必填字段，而 `useSource` composable 在调用前已经通过 `if (!siteStore.currentSite) return null` 排除了空值情况。

但如果用户通过数据源导入功能引入了格式不完整的站点配置（例如 `url` 为空字符串），适配器构造函数内部并不会报错（它们只是简单地将 `url` 赋值给 `this.api`），实际的网络请求错误会在后续调用 `getCategories()` 等方法时才暴露。这种"延迟失败"的特性意味着工厂创建成功并不等同于站点配置正确——消费方需要在使用适配器的每个异步方法中做好异常处理。

Sources: [useSource.ts](src/composables/useSource.ts#L9-L28), [factory.ts](src/adapters/factory.ts#L11-L31)

## 延伸阅读

- 工厂分发的七种适配器各自实现了哪些 CMS 协议解析逻辑？参见 [七种 CMS 适配器实现详解](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys)
- 工厂函数产出的 `ICmsAdapter` 实例需要满足怎样的接口契约？参见 [ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing)
- 工厂的唯一消费方 `useSource` 如何将适配器封装为响应式层？参见 [useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng)
- 站点配置从何而来、如何管理？参见 [站点管理 Store：数据源增删改查与默认源初始化](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua)