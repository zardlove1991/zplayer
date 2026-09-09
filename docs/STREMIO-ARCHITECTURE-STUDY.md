# Stremio 架构研究报告

> 研究对象：[Stremio/stremio-core](https://github.com/Stremio/stremio-core)（Rust 核心）+ [Stremio/stremio-web](https://github.com/Stremio/stremio-web)（React 外壳）
> 研究日期：2026-09-09
> 研究方法：浅克隆两个仓库读源码（非 README 转述），对照 zplayer 现状分析可借鉴项
> 版本快照：stremio-core `0.1.0` / stremio-core-web `0.62.1` / stremio-web `5.0.0-beta.39`
> 分支注记：两仓库默认分支均为 `development`，本文引用均基于该分支（`master` 是滞后的旧版——player.rs 仅 598 行、workspace 成员也不同，切错分支会对不上文中引用）

---

## 0. 一句话结论

Stremio 把**全部业务逻辑与状态**塞进一个 Rust crate，编译成 WASM 发布为 npm 包，各端 UI 只做渲染和输入转发。这套"核心/外壳"分离在架构形状上和 zplayer 的 `packages/shared` 是同一个方向，但 Stremio 走得更彻底：**平台抽象覆盖网络+存储+时间+调度+日志**，**数据源能力用 manifest 声明而非接口方法**，**状态变更精确到字段**。

**本文的立场**：形状值得学，语言不必学。不建议 zplayer 改�� Rust/WASM（§7 详述原因）。

---

## 1. 两个仓库的关系

| | stremio-core | stremio-web |
|---|---|---|
| 语言 | Rust（edition 2021，MSRV 1.77） | TypeScript / JavaScript + React 18.3 |
| 职责 | 全部业务逻辑、状态、数据源协议 | 渲染、输入、路由、i18n |
| 产物 | `crate-type = ["lib", "cdylib"]` → WASM | Webpack 打包的 SPA |
| 分发 | npm 包 `@stremio/stremio-core-web` | 自建构建 |
| 依赖方向 | **不知道 web 存在** | 依赖 core `0.62.1`（锁定版本号） |
| 构建工具 | Cargo + wasm-bindgen | Webpack 5 + Babel + Less |
| 包管理 | Cargo workspace | **pnpm**（`engines: node>=22, pnpm>=11`） |

**关键点：web 通过 npm 依赖消费 core，不是 monorepo 内部路径引用。**

```jsonc
// stremio-web/package.json
"dependencies": {
    "@stremio/stremio-core-web": "0.62.1",   // ← 精确版本，非 ^ 或 ~
    "@stremio/stremio-video": "0.0.96",      // ← 播放器也是独立包
    "@stremio/stremio-colors": "5.2.0",
    "@stremio/stremio-icons": "5.15.0"
}
```

core 独立版本化发布（已到 0.62.1），web 显式锁版本升级。好处是 core 的破坏性变更不会瞬间打穿所有端；代价是跨仓库联调要走 `npm link` 或本地路径覆盖。

> **对 zplayer 的直接启示**：你的 `packages/shared` 目前是 workspace 内部引用（`mobile/desktop 用 src 免预 build`）。这在双端阶段是对的——改一行立刻双端生效，没有发布摩擦。但如果将来端数变多（已有 mobile/desktop/tv/landing 四个），或者要开放给外部使用，Stremio 的"独立版本化"是必经之路。**现在不必改**，记住这个演进方向即可。

`stremio-core` 自身是个 Cargo workspace：

```toml
[workspace]
resolver = "2"
members = ["stremio-core-web", "stremio-derive", "stremio-watched-bitfield"]
```

- `stremio-core`（根）—— 纯业务逻辑，**不含任何平台代码**
- `stremio-core-web` —— WASM 绑定层 + Web 平台的 `Env` 实现
- `stremio-derive` —— `#[derive(Model)]` 过程宏
- `stremio-watched-bitfield` —— 已观看状态的位域压缩（独立到能单独发包）

这个切分很值得注意：**平台绑定层是独立 crate，不是根 crate 的一个 feature flag**。Android/iOS 各自会有对应的绑定 crate，核心 crate 永远干净。

---

## 2. core 的架构：严格的 Elm / MVU

`src/runtime/` 只有四��文件，是整个设计的心脏。

### 2.1 数据流

```
        ┌─────────────────────────────────────────────────┐
        │                                                 │
   Action ──dispatch──> Model::update() ──> (Vec<Effect>, Vec<Field>)
                             │                   │            │
                        写 RwLock<M>         异步副作用    变更的字段
                                                 │            │
                                          Env::exec_*    RuntimeEvent::NewState
                                                 │            │
                                            产生新 Msg ───┘    └──> UI 精确重渲染
        │                                        │
        └────────────────────────────────────────┘
```

### 2.2 Runtime 本体

```rust
pub struct Runtime<E: Env, M: Model<E>> {
    model: Arc<RwLock<M>>,
    tx: Sender<RuntimeEvent<E, M>>,
    env: PhantomData<E>,
}
```

**两个泛型参数 `E: Env` 和 `M: Model<E>` 就是全部的可变部分**——环境和模型。`PhantomData<E>` 表示 Env 只在类型层面参与，运行时零开销（所有 Env 方法都是关联函数，不需要实例）。

`dispatch` 是唯一入口：

```rust
pub fn dispatch(&self, action: RuntimeAction<E, M>) {
    let (effects, fields) = {
        let mut model = self.model.write().expect("model write failed");
        match action {
            RuntimeAction { field: Some(field), action } =>
                model.update_field(&Msg::Action(action), &field),   // 只更新指定字段
            RuntimeAction { action, .. } =>
                model.update(&Msg::Action(action)),                 // 广播给所有字段
        }
    };
    self.handle_effects(effects, fields);   // ← 锁已释放，再执行副作用
}
```

注意**写锁的作用域被大括号严格限制**——`update` 返回后立即释放，副作用在锁外执行。这避免了副作用里再 dispatch 导致的死锁。

### 2.3 Effect：副作用是数据，不是执行

```rust
pub enum Effect {
    Msg(Box<Msg>),              // 立即产生一条新消息
    Future(EffectFuture),       // 异步任务，完成后产生 Msg
}

pub enum EffectFuture {
    Concurrent(Future),   // 并发执行
    Sequential(Future),   // 排队执行
}
```

**`update` 不执行副作用，只返回"待办事项列表"。** 由 runtime 交给 `Env::exec_concurrent` / `exec_sequential` 执行。

这是 `src/unit_tests/` 能覆盖 player、ctx、streaming_server、deep_links、calendar 等全部业务的根本原因——**update 是纯函数，测试不需要网络、不需要 mock 时序**。

`Concurrent` / `Sequential` 的区分也很实用：拉列表���以并发，但"写库存 → 推送到 API"必须排队。

### 2.4 `Effects.has_changed`：精确重渲染的开关

```rust
pub struct Effects {
    effects: Vec<Effect>,
    /// 是否改变了 Model 中的东西。
    /// 为 true 时会把对应 model 字段标记为已变更，
    /// 触发携带全部变更字段的 RuntimeEvent::NewState
    pub has_changed: bool,
}

impl Effects {
    pub fn none() -> Self { Effects { effects: vec![], has_changed: true } }
    pub fn unchanged(mut self) -> Self { self.has_changed = false; self }   // 显式标记未变更
    pub fn join(mut self, mut effects: Effects) -> Self {
        self.has_changed = self.has_changed || effects.has_changed;   // 或运算合并
        self.effects.append(&mut effects.effects);
        self
    }
}

impl Default for Effects {
    fn default() -> Self { Self::none().unchanged() }   // 默认 = 无副作用 + 未变更
}
```

这个布尔位一路冒泡到 `RuntimeEvent::NewState(Vec<M::Field>)`，UI 只重渲染真正变了的字段。**这是 Vue 响应式系统自动帮你做的事**，Rust 里需要手写——所以对 zplayer 来说这条不用学，Vue 已经有了。

但**设计意图值得学**：状态变更通知应该携带"变了什么"，而不是"有东西变了，你自己去 diff"。

### 2.5 `#[derive(Model)]` 宏做了什么

`stremio-derive/src/lib.rs` 为结构体的每个字段生成一个 enum variant，并生成 `update_field` 的匹配分支：

```rust
// 强制约束：必须有 ctx 字段
assert!(
    fields.named.iter().any(|field| field.ident.as_ref().unwrap() == "ctx"),
    "ctx field is required"
);
```

生成的分支区分 `ctx` 和其他字段：

```rust
// ctx 字段：用 Update trait（不需要额外上下文）
Self::Field::Ctx => {
    let ctx_effects = Update::<Env>::update(&mut self.ctx, &msg);
    let fields = if ctx_effects.has_changed { vec![Self::Field::Ctx] } else { vec![] };
    (ctx_effects.into_iter().collect(), fields)
}

// 其他字段：用 UpdateWithCtx trait（能读到 ctx）
Self::Field::Player => {
    let model_effects = UpdateWithCtx::<Env>::update(&mut self.player, &msg, &self.ctx);
    let fields = if model_effects.has_changed { vec![Self::Field::Player] } else { vec![] };
    (model_effects.into_iter().collect(), fields)
}
```

对应两个 trait：

```rust
pub trait Update<E: Env>        { fn update(&mut self, msg: &Msg) -> Effects; }
pub trait UpdateWithCtx<E: Env> { fn update(&mut self, msg: &Msg, ctx: &Ctx) -> Effects; }
```

**设计要点**：`ctx`（用户、库、设置、已装 addon）是全局单例上下文，所有其他 model 只读它。这避免了"每个 model 各存一份用户信息然后不同步"的经典问题。

### 2.6 Action 的组织

`src/runtime/msg/action.rs` 按领域切分，且**每个 enum 都能从 JSON 反序列化**：

```rust
#[derive(Clone, Deserialize, Debug)]
#[serde(tag = "action", content = "args")]
pub enum ActionCtx {
    Authenticate(AuthRequest),
    Logout,
    InstallAddon(Descriptor),
    UninstallAddon(Descriptor),
    AddToLibrary(MetaItemPreview),
    LibraryItemMarkAsWatched { id: LibraryItemId, is_watched: bool },
    ToggleLibraryItemNotifications(LibraryItemId, bool),
    ClearSearchHistory,
    // ...
}

#[derive(Clone, Deserialize, Debug)]
#[serde(tag = "action", content = "args")]
pub enum ActionCatalogWithFilters { LoadNextPage }
```

`#[serde(tag = "action", content = "args")]` 让 JS 侧可以直接发：

```js
core.transport.dispatch({ action: 'LoadNextPage' }, 'discover');
core.transport.dispatch({ action: 'InstallAddon', args: descriptor }, 'ctx');
```

**这个"Action 即 JSON 协议"的���计是跨语言边界的关键**——UI 用什么语言都行，只要能发 JSON。

---

## 3. `Env` trait —— 和 zplayer 的 `setPlatformHttp` 是同一个设计，但覆盖面大得多

### 3.1 完整签名

```rust
pub trait Env {
    fn fetch<IN, OUT>(request: Request<IN>) -> TryEnvFuture<OUT>;
    fn get_storage<T>(key: &str) -> TryEnvFuture<Option<T>>;
    fn set_storage<T>(key: &str, value: Option<&T>) -> TryEnvFuture<()>;
    fn exec_concurrent<F>(future: F);
    fn exec_sequential<F>(future: F);
    fn now() -> DateTime<Utc>;
    fn local_now() -> DateTime<FixedOffset> {           // 默认实现
        Self::now().with_timezone(&Local).fixed_offset()
    }
    fn flush_analytics() -> EnvFuture<'static, ()>;
    fn analytics_context(ctx: &Ctx, streaming_server: &StreamingServer, path: &str) -> serde_json::Value;
    #[cfg(debug_assertions)]
    fn log(message: String);

    fn addon_transport(transport_url: &Url) -> Box<dyn AddonTransport>   // 默认实现
    where Self: Sized + 'static {
        match transport_url.scheme() {
            "http" | "https" => Box::new(AddonHTTPTransport::<Self>::new(transport_url.to_owned())),
            _ => Box::new(UnsupportedTransport::new(transport_url.to_owned())),
        }
    }

    fn migrate_storage_schema() -> TryEnvFuture<()> where Self: Sized { /* 默认实现，见 3.4 */ }
}
```

### 3.2 与 zplayer 现状对照

zplayer 现在只抽象了 HTTP：

```ts
// packages/shared/src/core/http.ts
export function setPlatformHttp(impl: PlatformHttp): void { _impl = impl }
export function useHttpClient(): HttpClient { return impl().client }
```

| 能力 | Stremio | zplayer |
|---|---|---|
| 网络 | `Env::fetch` | ✅ `HttpClient` + `setPlatformHttp` |
| 存储 | `Env::get_storage` / `set_storage` | ❌ 各处直接调 `uni.setStorageSync` / `localStorage` |
| 时间 | `Env::now()` | ❌ 直接 `Date.now()` |
| 任务调度 | `exec_concurrent` / `exec_sequential` | ❌ 裸 Promise |
| 日志 | `Env::log` | ❌ 裸 `console.log` |
| 存储迁移 | `migrate_storage_schema()` | ❌ 无 |

**存储没抽象的代价在 CLAUDE.md 里已经写着了**：

> `index.ts::recordStripMiss` + `ploader-string.ts` IIFE 内同名逻辑。自动把 `{baseUrl, hostname, extinfDurs}` 环形存 20 条进 storage（`utils/index.ts` 走 `uni.setStorageSync`、**pLoader 走裸 `localStorage` 因为 webview 看不到 `uni`**）

同一个功能写两遍、走两套 API——这正是缺统一存储抽象的直接后果。

**实测**（2026-09-09 在当前 HEAD 上 grep）：`packages/shared/src` 里有 **5 处裸 `localStorage` 调用**（`novel-resolve-cache.ts` 3 处 + `useSync.ts` 2 处，无一处走注入抽象）：

```
packages/shared/src/novel/utils/novel-resolve-cache.ts   getItem / setItem / removeItem（STORAGE_KEY）
packages/shared/src/sync/useSync.ts:92-95                getDeviceId 的 getItem / setItem
```

`packages/shared` 是要给 mobile（含 APP 端，逻辑层无 `window`）和 desktop 共用的。这里直接调 `localStorage` 等于**硬编码了浏览器环境假设**。`novel-resolve-cache.ts` 用 `hasLocalStorage` 做了守卫（说明作者意识到了问题），但守卫的降级路径是"直接不缓存"——APP 端静默失去缓存能力。**更实际的危害在 `useSync.ts::getDeviceId`**：APP 逻辑层 `localStorage` 未定义 → ReferenceError 被 try/catch 吞掉 → **每次调用都生成新的随机 device id**，WebDAV 同步的设备身份跨会话漂移。

> **进度注记（2026-09-09 当日修复）**：存储注入点其实早已存在（`core/storage.ts::setPlatformStorage`，mobile/desktop 均已注入），缺的只是业务接线。这 5 处已在分支 `refactor/platform-storage-wiring` 全部改走注入抽象（core 新增 `tryGetStorageSync`/`trySetStorageSync` 安全变体），`getDeviceId` 的漂移 bug 随之修复；desktop 注入的 `getSync` 补了「JSON.parse 失败回落原字符串」兜底，老用户的存量裸字符串 device-id 不会一次性换掉。

### 3.3 时间可注入的价值（对 zplayer 特别相关）

`Env::now()` 而非直接 `Utc::now()`。这看着是洁癖，但对 zplayer 是实打实的收益。

CLAUDE.md 里有大量时间相关的排查经验：

> **根因（90% 情况）**：migu_video 等上游 CDN 的 URL 签名是时间绑定的，URL 里的 `timestamp` / `SecurityKey` / `client_ip` 几分钟到十几分钟就过期
>
> **修复方向**：IPTV 源 store 加 `lastSyncedAt` 字段，sync 超过 N 分钟自动重新拉源

如果时间可注入，"签名过期 10 分钟后应该自动重新 sync" 这条逻辑能写成秒级单测，不用等真机、不用手动改系统时钟。现在这类逻辑只能靠用户反馈来验证。

### 3.4 存储 schema 版本迁移（zplayer 有真实风险）

```rust
fn migrate_storage_schema() -> TryEnvFuture<()> {
    Self::get_storage::<u32>(SCHEMA_VERSION_STORAGE_KEY)
        .and_then(|schema_version| async move {
            let mut schema_version = schema_version.unwrap_or_default();
            if schema_version > SCHEMA_VERSION {
                return Err(EnvError::StorageSchemaVersionDowngrade(schema_version, SCHEMA_VERSION));
            }
            if schema_version == 0 {
                migrate_storage_schema_to_v1::<Self>()
                    .map_err(|e| EnvError::StorageSchemaVersionUpgrade(Box::new(e)))
                    .await?;
            }
            // ... v1→v2, v2→v3 逐级迁移
        })
}
```

三个设计点：

1. **版本号本身也存在 storage 里**，启动时先读
2. **降级直接报错**而非静默继续——用户从新版回退到旧版时，旧代码读不懂新格式，报错比数据错乱好
3. **逐级迁移**（0→1→2→3），不是"从任意版本直接跳到最新"

**zplayer 的风险**：CLAUDE.md 表格里列了 9 个持久化 Pinia store，但**实测（2026-09-09，当前 HEAD）`packages/shared/src` 里已经有 36 个 `defineStore`**：

```
audio 4 / comic 5 / live 4 / music 7 / novel 7 / video 6 / weather 1 / ai 1 / sync 1
```

CLAUDE.md 的表格已经落后于代码。**36 个 store 目前没有任何版本概念。**

举个具体的：`HistoryItem.episodeProgressMap` 按集存储 `{ progress, duration }`。如果哪天要给它加个字段、或者改成按 `(playFlag, epIndex)` 复合键，老用户 localStorage 里的旧结构会被新代码直接当新结构读——**不报错，但数据错乱**。历史进度错乱这种问题用户很难描述清楚，你也很难复现。

store 数量从 9 涨到 36 这件事本身就是信号：结构演进的概率随 store 数量线性上升，而没有版本号意味着每次演进都是一次静默风险。

### 3.5 类型化错误码（对 zplayer 特别相关）

```rust
pub enum EnvError {
    Fetch(String),                              // code 1
    AddonTransport(String),                     // code 2
    Serde(String),                              // code 3
    StorageUnavailable,                         // code 4
    StorageSchemaVersionDowngrade(u32, u32),    // code 5
    StorageSchemaVersionUpgrade(Box<EnvError>), // code 6
    StorageReadError(String),                   // code 7
    StorageWriteError(String),                  // code 8
    Other(String),                              // code 1001
}
```

每个变体有 `message()`（人类可读）和 `code()`（机器可读），并自定义 `Serialize` 输出 `{code, message}`。

对比 CLAUDE.md 记录的痛点：

> 拦截错误被 `uni.request` 包装成模糊的 `errMsg: "request:fail"`，**没有具体原因**

以及那条"最高频根因"的排查流程——grep `http://`、curl 模拟、看 status code——本质上是在**人工恢复被丢掉的错误类型信息**。如果 `HttpClient` 的错误是 `{ code: 'CLEARTEXT_BLOCKED' | 'CORS' | 'TIMEOUT' | 'HTTP_ERROR', status?, url }` 这样的判别联合，日志里一眼可辨，不用每次都走一遍诊断流程。

---

## 4. addon 系统 —— 和 zplayer 的 adapter 是同一个问题，解法根本不同

### 4.1 传输层只有两个方法

```rust
pub trait AddonTransport {
    fn resource(&self, path: &ResourcePath) -> TryEnvFuture<ResourceResponse>;
    fn manifest(&self) -> TryEnvFuture<Manifest>;
}
```

对比 zplayer：

```ts
// packages/shared/src/video/adapters/types.ts
export interface ICmsAdapter {
  getCategories(): Promise<CmsCategory[]>
  getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList>
  getVideoDetail(id: string): Promise<CmsVideoDetail>
  getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]>
  search(keyword: string, page: number): Promise<CmsVideoList>
}
```

**五个方法 vs 两个方法。** 差别不在数量，在于**能力表达的位置**。

### 4.2 能力从"方法签名"移到"数据"

```rust
pub struct ResourcePath {
    pub resource: String,      // "catalog" | "meta" | "stream" | "subtitles"
    pub r#type: String,        // "movie" | "series" | "tv" | "channel"
    pub id: String,            // "tt7440726"
    pub extra: Vec<ExtraValue>,// 额外查询参数
}
```

一个 `resource(path)` 调用，`resource` 字段决定要什么。**新增资源类型 = 加一个字符串常量，`AddonTransport` 接口一行不动，已有实现一行不改。**

zplayer 现状：`ICmsAdapter` 每加一种能力（弹幕、多清晰度、演员表、相关推荐…）就要：
1. 改接口
2. 改全部 10 个 adapter（即使 9 个不支持，也得写个抛错或返回空的桩）
3. 改所有调用点的类型处理

### 4.3 manifest 声明支持什么

```rust
pub struct Manifest {
    pub id: String,
    pub version: Version,
    pub name: String,
    pub types: Vec<String>,                    // 支持的内容类型
    pub resources: Vec<ManifestResource>,      // 支持的资源
    pub id_prefixes: Option<Vec<String>>,      // 支持的 id 前缀，如 "tt"(IMDB) "kitsu"
    pub catalogs: Vec<ManifestCatalog>,
    pub addon_catalogs: Vec<ManifestCatalog>,
    pub behavior_hints: ManifestBehaviorHints,
}

pub struct ManifestBehaviorHints {
    pub adult: bool,
    pub p2p: bool,
    pub configurable: bool,
    pub configuration_required: bool,
}
```

调用前先看 manifest，不支持就不发请求。

**zplayer 的 novel 模块已经走对了这条路**：

```ts
// packages/shared/src/novel/adapters/types.ts
/**
 * 所有方法都是可选的 —— adapter 只需要实现自己能力范围内的部分。
 * `capabilities` 字段声明它实际支持哪些能力。
 *
 * 能力矩阵示例：
 *   - sourceC:  search + detail + read
 *   - rank-only source: rank
 */
export interface INovelAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: NovelCapabilities
  search?(keyword: string, page?: number): Promise<NovelSearchResult[]>
  // ...
}
```

**novel 对，video 还停在旧模式。** 这是 zplayer 内部两套设计并存的状态。Stremio 证明了 capabilities 这条路能撑到 10 年、几百个第三方 addon。

### 4.4 宽容解析：第三方数据必然是脏的

`ManifestResource` 同时接受两种 JSON 格式（源码 doc comment 里有完整示例）：

```jsonc
// 短格式
"resources": ["catalog", "meta", "subtitles"]

// 长格式
"resources": [
    { "name": "catalog", "types": ["anime", "series"], "idPrefixes": ["tt", "kitsu"] },
    "meta",
    "subtitles"
]
```

配合大量宽容解析标注：

```rust
#[serde(default)]
#[serde_as(deserialize_as = "DefaultOnError<NoneAsEmptyString>")]
pub logo: Option<Url>,

#[serde(default)]
#[serde_as(deserialize_as = "UniqueVec<Vec<_>, ManifestCatalogUniqueVecAdapter>")]
pub catalogs: Vec<ManifestCatalog>,
```

- `DefaultOnError` —— 解析失败用默认值，**不让整个 manifest 失败**
- `NoneAsEmptyString` —— 空字符串当 `None`（第三方常返回 `"logo": ""`）
- `UniqueVec` —— 自动去重

**对 zplayer 的 `RuleBasedAdapter` 直接适用**——它解析用户导入或私有插件写入的 JSON 规则，处境完全相同。一个字段格式不对就整条规则报废，对用户是很差的体验。

---

## 5. WASM 桥 —— 最精巧的部分

### 5.1 core 不在主线程跑

`stremio-core-web/src/worker.js`：

```js
const Bridge = require('./bridge');
const bridge = new Bridge(self, self);

self.init = async ({ appVersion, shellVersion }) => {
    // WASM 在 worker 里没有 document，打个 shim
    self.document = { baseURI: self.location.href };
    self.app_version = appVersion;
    self.shell_version = shellVersion;

    // 把主线程的浏览器 API 包装成本地异步函数
    self.get_location_hash        = async ()           => bridge.call(['location', 'hash'], []);
    self.local_storage_get_item   = async (key)        => bridge.call(['localStorage', 'getItem'], [key]);
    self.local_storage_set_item   = async (key, value) => bridge.call(['localStorage', 'setItem'], [key, value]);
    self.local_storage_remove_item= async (key)        => bridge.call(['localStorage', 'removeItem'], [key]);

    const { default: initialize_api, initialize_runtime, get_state, dispatch, ... }
        = require('./stremio_core_web.js');
    self.getState = get_state;
    self.dispatch = dispatch;

    await initialize_api(require('./stremio_core_web_bg.wasm'));
    await initialize_runtime((event) => bridge.call(['onCoreEvent'], [event]));
};
```

**解决的问题**：WASM 跑在 Web Worker 里，没有 `localStorage`、没有 `location`、没有 `document`。桥让 Rust 侧的 `WebEnv` 实现可以"调用"主线程的浏览器 API，写起来像本地异步函数。

### 5.2 bridge.js：45 行的双向 path-based RPC

```js
function Bridge(scope, handler) {
    // 接收端：按路径解析出目标，调用，回传结果
    handler.addEventListener('message', async ({ data: { request } }) => {
        if (!request) return;
        const { id, path, args } = request;
        try {
            const value = path.reduce((value, prop) => value[prop], scope);   // ← 核心
            let data;
            if (typeof value === 'function') {
                const thisArg = path.slice(0, -1).reduce((v, p) => v[p], scope);   // 保住 this
                data = await value.apply(thisArg, args);
            } else {
                data = await value;
            }
            handler.postMessage({ response: { id, result: { data } } });
        } catch (error) {
            handler.postMessage({ response: { id, result: { error } } });
        }
    });

    // 发送端：生成 id，postMessage，按 id 配对响应
    this.call = async (path, args) => {
        const id = getId();
        return new Promise((resolve, reject) => {
            const onMessage = ({ data: { response } }) => {
                if (!response || response.id !== id) return;
                handler.removeEventListener('message', onMessage);
                if ('error' in response.result) reject(response.result.error);
                else resolve(response.result.data);
            };
            handler.addEventListener('message', onMessage);
            handler.postMessage({ request: { id, path, args } });
        });
    };
}
```

三个设计亮点：

1. **路径数组而非方法名字符串** —— `['localStorage', 'getItem']` 用 `reduce` 逐层取值，天然支持嵌套对象，不需要在两侧维护方法注册表
2. **`thisArg` 单独取** —— `path.slice(0, -1)` 拿到宿主对象，`apply` 保住 `this`。少了这行，`localStorage.getItem` 会因为 `this` 丢失而报错
3. **同一个类两端复用** —— worker 侧 `new Bridge(self, self)`，主线程侧 `new Bridge(window, worker)`。`scope`（谁提供 API）和 `handler`（谁收发消息）分离，一个类干两件事

> **对 zplayer 的相关性**：这套模式和你的 renderjs 桥接问题**结构相同**。CLAUDE.md 记录的：
>
> > `<script setup>` 跑在 uni-app **逻辑层**（JSCore/V8 isolate，**无 `window`**）… pLoader 跑在 **renderjs webview**，读 `window.__zplayerM3u8Tools` 永远是 `undefined`
>
> 你当时的解法是"把所有工具函数内联进 IIFE 字符串"，代价是那 7 个连锁 bug（反引号闭合 template literal、`new Function` 作用域、fetch 不存在…）。Bridge 模式是另一条路：**不搬代码，搬调用**。逻辑层和 renderjs 之间已有 `$ownerInstance.callMethod` 通道，包一层 path-based RPC 就能让 renderjs 调逻辑层的函数。
>
> **但要诚实说明**：你也记录过 `callMethod` 回调链在 APP 真机上会断裂（`novel-reader-app-renderjs-measuretext-infinite-loop` 那条），所以这条路在 uni-app 上不一定走得通。这是**值得评估的方向，不是确定的方案**——要先写个最小验证确认 `callMethod` 双向回调在目标机型上可靠。

### 5.3 多端序列化抽象

```rust
/// 允许在特定平台上序列化某个结构体。
/// 例如：
/// - protobuf for kotlin
/// - JSON for wasm
pub trait SerializeModel<Out> {
    type Error;
    fn serialize_model(&self) -> Result<Out, Self::Error>;
}
```

配套 13 个 `serialize_*.rs` 文件（`serialize_player.rs`、`serialize_ctx.rs`、`serialize_discover.rs`…）。

**要点：核心 model 和"传给 UI 的形状"是两回事。** UI 需要的往往是加工过的视图模型（拼好的 deep link、算好的进度百分比、过滤后的列表），而不是内部状态的裸 dump。Stremio 用独立的序列化层做这层转换，且**每个平台可以有自己的格式**（Android 用 protobuf，Web 用 JSON）。

同一目录下还有 `deep_links_ext/`——把核心的 deep link 转成 web 专用格式（`into_web_deep_links()`）。平台差异集中在绑定层，核心保持中立。

---

## 6. web 端如何消费

### 6.1 三类监听器分流

`src/core/CoreProvider.tsx`：

```tsx
const onCoreEvent = ({ name, args }: NewStateEvent | CoreEventEvent) => {
    switch (name) {
        case 'NewState':
            stateListeners.current.forEach((listener) => listener(args));   // args = 变更的字段名数组
            break;
        case 'CoreEvent': {
            switch (args.event) {
                case 'Error': {
                    const { source, error } = args.args;
                    errorListeners.current.forEach((l) => l(source, error));
                    break;
                }
                default:
                    eventListeners.current.forEach((l) => l(args.event, args.args));
                    break;
            }
            break;
        }
    }
};
```

**错误被单独分流**——不混在普通事件里。UI 可以有统一的错误处理（toast、上报 Sentry），不需要每个组件自己判断。

### 6.2 `useModelState`：按字段订阅

`src/common/useModelState.js` 是 web 端最值得读的文件，几个关键设计：

```js
const onNewState = async (models) => {
    // ① 过滤：这次变更跟我无关就直接返回
    if (models.indexOf(model) === -1 &&
        (!Array.isArray(deps) || intersection(deps, models).length === 0)) {
        return;
    }

    // ② 请求序号防竞态
    const currentRequest = ++request;
    const state = await core.transport.getState(model);
    if (!active || currentRequest < appliedRequest) return;   // 旧响应直接丢弃
    appliedRequest = currentRequest;

    setState(typeof map === 'function' ? map(state) : state);
};

// ③ 节流
const onNewStateThrottled = throttle(onNewState, timeout);

// ④ 只在路由激活时订阅
if (routeActive) {
    core.on('state', onNewStateThrottled);
    onNewState([model]);
}
```

加上 reducer 里的**逐键 deepEqual**——只有真变了的键才换引用，没变的保持原引用，最大化 React 的 memo 命中：

```js
const state = keys.reduce((result, key) => {
    const equal = hasOwnProperty(prevState, key) && deepEqual(prevState[key], nextState[key]);
    changed = changed || !equal;
    result[key] = equal ? prevState[key] : nextState[key];   // ← 复用旧引用
    return result;
}, {});
return changed ? state : prevState;   // 整体没变就返回原对象
```

以及自动卸载：

```js
React.useEffect(() => {
    return () => { core.transport.dispatch({ action: 'Unload' }, model); };
}, []);
```

**②③④ 三条对 zplayer 直接适用**，跟语言无关：

- **② 请求序号防竞态**——你踩过同类问题：`music-stale-ontimeupdate-on-song-change`（"loadAndPlay 在 await getStreamUrl 窗口内旧音频 onTimeUpdate 仍触发"），解法是加 `isChangingSong` 标记。请求序号是同一个模式的通用版本
- **④ 路由未激活不订阅**——uni-app 的 `onShow`/`onHide` 正好对应
- **Unload action**——离开页面时显式通知核心释放资源

---

## 7. 不建议照搬的部分

### 7.1 别改用 Rust / WASM

代价在源码里写得很清楚：

**① `Send` 约束和 wasm-bindgen 冲突：**

```toml
# Adds `Send` marker trait to the `Env` trait methods and `EnvFuture`.
# It's required for environments that do not support `Send`.
# If enabled for `wasm` it will cause a compile error!
# see https://github.com/rustwasm/wasm-bindgen/issues/2833
env-future-send = []
```

而且默认关不掉：

```toml
# TODO: env-future-send should be enabled by default
# but our `TestEnv` for `unit_tests` uses a MutexGuard which is not Send.
default = []
```

**这是个上游 issue 导致的、写在 TODO 里、至今没解决的架构妥协。**

**② worker 环境缺 API 要打 shim：**

```js
// TODO remove the document shim when this PR is merged
// https://github.com/cfware/babel-plugin-bundled-import-meta/pull/26
self.document = { baseURI: self.location.href };
```

**③ 工具链成本**：Cargo + wasm-bindgen + wasm-pack + 特定 Rust 版本（`rust-toolchain.toml`）+ 15 个手写序列化文件。你的团队和 uni-app 生态吃不下这个。

### 7.2 别照搬 `has_changed` 手动脏标记

Vue 的响应式系统已经自动做了这件事。Rust 里需要手写是因为没有响应式原语。

### 7.3 别急着拆成独立 npm 包

Stremio 的 core 独立发版（0.62.1）是因为要供多个独立仓库的客户端消费。zplayer 的 mobile/desktop/tv 都在同一个 monorepo 里，`workspace:*` 引用 + 免预 build 是更快的开发循环。**等到有外部消费者时再说。**

---

## 8. 对 zplayer 的可执行建议

按"收益/成本比"排序。**全部是建议，不是已定方案。**

### 建议 1：扩大平台抽象到存储和时间 —— 存储半已落地，剩时间注入

**2026-09-09 进度**：存储部分已落地——`core/storage.ts` 的 `setPlatformStorage` 注入点早已建好（mobile/desktop 均已注入），shared 内 5 处裸 `localStorage` 已在分支 `refactor/platform-storage-wiring` 接线改走注入抽象，`useSync` 的 APP 端 device-id 漂移 bug 随之修复。剩余部分：

```ts
// packages/shared/src/core/platform.ts（时间注入）
export interface PlatformEnv {
  now(): number                               // 可注入的时间源
  log(level: 'debug' | 'warn' | 'error', msg: string, ctx?: object): void
}

export function setPlatformEnv(impl: PlatformEnv): void
```

**立刻获得的能力**：签名过期、`lastSyncedAt`、catchup 时间窗口这类逻辑可单测。

**刻意不做**：`now()` 暂不预建——这些时间逻辑在 AGENTS.md 里还是"不在这次改"的方向，没有消费方就加是死代码。等第一个真实消费方（如 IPTV `lastSyncedAt`）落地时再加。

**成本**：半天。纯增量，不动现有 `setPlatformHttp` / `setPlatformStorage`。

### 建议 2：给持久化 store 加 schema 版本 —— 防的是静默数据损坏

```ts
// packages/shared/src/core/storage-schema.ts
const SCHEMA_VERSION = 1

type Migration = (old: unknown) => unknown

export function loadPersisted<T>(key: string, migrations: Record<number, Migration>): T | null {
  const stored = env.storage.get<{ __v: number, data: unknown }>(key)
  if (!stored) return null
  if (stored.__v > SCHEMA_VERSION) {
    env.log('error', `storage 降级：${key} 版本 ${stored.__v} > 当前 ${SCHEMA_VERSION}`)
    return null   // 拒绝读，而不是错误解释
  }
  let data = stored.data
  for (let v = stored.__v; v < SCHEMA_VERSION; v++) {
    data = migrations[v]?.(data) ?? data       // 逐级迁移
  }
  return data as T
}
```

**为什么现在做**：`HistoryItem.episodeProgressMap`、`novel-source.customRules`、`site.sites` 这几个结构最可能演进。等到真出问题时，用户数据已经错乱了，且很难复现。**36 个 store 且还在增长**，每多一个就多一份静默风险。

**成本**：半天到一天。不必一次覆盖 36 个——先给风险最高的 `video/history` 和 `novel-source` 加，其余沿用无版本读取（`__v` 缺失时视为 v0）。

### 建议 3：`ICmsAdapter` 向 capabilities 收敛 —— 中等成本，解决"加能力要改 10 个文件"

**不建议**照搬 `resource(path)` 那种完全泛化的形式——TS 里字符串 key 的类型推导体验很差，会丢掉现在 `getVideoDetail(): Promise<CmsVideoDetail>` 的类型安全。

**建议**照搬 novel 模块已经验证过的形式：

```ts
export interface CmsCapabilities {
  categories: boolean
  list: boolean
  detail: boolean
  playUrl: boolean
  search: boolean
  // 新增能力只加字段，不改已有 adapter
  danmaku?: boolean
  qualities?: boolean
}

export interface ICmsAdapter {
  readonly type: string
  readonly capabilities: CmsCapabilities
  getCategories?(): Promise<CmsCategory[]>          // ← 变可选
  getVideoList?(...): Promise<CmsVideoList>
  // ...
}
```

调用侧统一走 `useFilm()` 检查 capabilities 再调，不支持就降级而非抛错。

**收益**：新能力零成本加入；CLAUDE.md 提到的"MusicFree 插件无 `getHotSongs`/`getHotArtists`"、"空壳模式硬编码内置源名"这类问题，本质都是缺能力声明。

**成本**：2-3 天，10 个 adapter 都要加 `capabilities` 字段（但方法实现不用动）。

**风险**：调用点较多，要一起改。建议分两步——先加 `capabilities` 字段（纯增量，不改方法签名），跑一版；再把方法改可选。

### 建议 4：播放器状态机抽到 shared —— 成本最高，但也是当前最痛的地方

现状（实测行数）：

```
apps/mobile/src/pages-sub/player/index.vue     1012 行
apps/desktop/src/views/Player.vue              1133 行
apps/desktop/src/components/FooterPlayer.vue    509 行
apps/desktop/src/components/MiniVideoPlayer.vue 377 行
```

Stremio 的 `src/models/player.rs` 是 **1745 行 + 一整个 `unit_tests/player/` 目录**，包含 `Selected` / `VideoParams` / `next_video` / `next_streams` / `stream_state` / `intro_outro` / `seek_history` / `skip_gaps` 等完整状态。

**双端各写一遍的代价，CLAUDE.md 里全是证据**：
- `dplayer-pluginoptions-shallow-merge-drops-ploader` —— desktop DPlayer 浅合并吞掉 pLoader
- `hlsjs-1x-loader-callback-signature` —— desktop hls.js 1.6 和 mobile 0.7.6 回调签名不同
- `app-m3u8-ploader-7-bugs` —— mobile pLoader 7 个连锁 bug
- ad-strip 算法要"三处同步"（`index.ts` + `ploader-string.ts` + vite 复用）

**建议的切法**——只抽**纯状态机**，不抽播放器实例：

```ts
// packages/shared/src/video/player/machine.ts
export interface PlayerState {
  selected: { videoId, siteId, playFlag, epIndex } | null
  meta: Loadable<VideoDetail>
  stream: Loadable<StreamUrl>
  nextEpisode: Episode | null
  progress: { current: number, duration: number }
  skipConfig: { head: number, end: number }
}

export type PlayerAction =
  | { type: 'Load', payload: Selected }
  | { type: 'TimeUpdate', payload: number }
  | { type: 'Ended' }
  | { type: 'NextEpisode' }
  | { type: 'Unload' }

// 纯函数：无副作用，返回新状态 + 待办副作用
export function playerReducer(
  state: PlayerState,
  action: PlayerAction
): [PlayerState, PlayerEffect[]]
```

副作用（`FetchStream` / `SaveProgress` / `ReportAnalytics`）由各端 executor 执行——mobile 喂给 yb-video，desktop 喂给 DPlayer。

**这样切的好处**：
- "播到 95% 自动下一集"、"跳过片头片尾"、"5 秒存一次进度"、"续播集数计算" 这些逻辑只写一遍，可单测
- 两端播放器实例差异（yb-video vs DPlayer、hls.js 0.7.6 vs 1.6）留在各端 executor 里，本来就不该共享

**成本**：一周左右，且要小心不破坏现有行为。**建议放到建议 1-3 之后**——那三条是纯增量、低风险，这条要动核心播放路径。

### 建议 5（可选）：类型化 HTTP 错误

```ts
export type HttpError =
  | { kind: 'cleartext-blocked', url: string }    // APP 端 ATS / cleartext 拦截
  | { kind: 'cors', url: string }                 // 仅 H5
  | { kind: 'timeout', url: string, ms: number }
  | { kind: 'http', url: string, status: number }
  | { kind: 'network', url: string, raw: string }
```

在 `UniHttpClient` 里把 `errMsg: "request:fail"` + URL 是 `http://` 这个组合直接判成 `cleartext-blocked`。

**收益**：CLAUDE.md 里那套"grep `http://` → curl 模拟 → 看 status code"的人工诊断流程，变成日志里一行就能看出来。

---

## 9. 一页速查

| Stremio 的做法 | zplayer 现状 | 建议 | 优先级 |
|---|---|---|---|
| `Env` 抽象网络+存储+时间+调度+日志 | HTTP+存储已注入；shared 5 处裸调用已接线（2026-09-09）；时间未抽象 | 补 `now()`（待有消费方） | **高**（成本最低） |
| `migrate_storage_schema()` 逐级迁移 + 拒绝降级 | 36 个持久化 store 全无版本 | 加 `__v` 字段 + 迁移表 | **高**（防静默损坏） |
| manifest 声明 capabilities | novel ✅ / video ❌ | video 对齐 novel | 中 |
| `AddonTransport` 两方法 + `ResourcePath` | `ICmsAdapter` 五方法 | 方法改可选，**不必完全泛化** | 中 |
| `EnvError` 带 code 的枚举 | `errMsg: "request:fail"` | 类型化 `HttpError` | 中 |
| `models/player.rs` 1745 行 + 单测 | 双端 ~3000 行分散 | 抽纯状态机，副作用留各端 | 中（成本高，放最后） |
| `DefaultOnError` / `NoneAsEmptyString` 宽容解析 | RuleBasedAdapter 严格解析 | 加容错，单字段失败不废整条 | 中 |
| `useModelState` 请求序号防竞态 | 靠 `isChangingSong` 等临时标记 | 通用化成 composable | 低 |
| Bridge path-based RPC | pLoader 内联全部工具函数 | **先验证 `callMethod` 可靠性**再考虑 | 低（有已知风险） |
| Elm/MVU + `Effect` 数据化 | Pinia store + 直接副作用 | 仅播放器等复杂状态值得 | 低 |
| core 独立 npm 发版 | workspace 内部引用 | **保持现状**，有外部消费者再说 | — |
| Rust / WASM | TS | **不要改** | — |

---

## 10. 阅读路径（想自己读源码的话）

按这个顺序，一小时能吃透主干：

1. `stremio-core/src/runtime/` —— 四个文件全读（`effects.rs` 最短且最关键）
2. `stremio-core/src/runtime/env.rs` 的 `pub trait Env` —— 平台抽象的完整边界
3. `stremio-core/src/addon_transport/addon_transport.rs` —— 7 行，看能力如何数据化
4. `stremio-core/src/types/addon/manifest.rs` —— 看 doc comment 里的短/长格式示例
5. `stremio-core/stremio-core-web/src/bridge.js` —— 45 行的双向 RPC
6. `stremio-web/src/common/useModelState.js` —— 消费侧的竞态/节流/订阅处理
7. `stremio-core/src/models/player.rs` —— 播放器状态机（1745 行，可只看 struct 定义）

复现克隆命令：

```bash
git clone --depth 1 https://github.com/Stremio/stremio-core.git
git clone --depth 1 https://github.com/Stremio/stremio-web.git
```

---

## 附：本文的局限

- **只读了源码，没有运行过。** 构建产物、真实性能、WASM 包体积都没实测。
- **没读全部 model。** `src/models/` 下 15 个文件，只精读了 `player.rs` 的 struct 定义和 `WebModel` 的组合方式。
- **Android/iOS 绑定层没看。** 仓库里只有 web 绑定（`stremio-core-web`），移动端绑定在别的仓库，`SerializeModel<Out>` 提到的 "protobuf for kotlin" 没能验证。
- **建议部分的成本估算是粗略量级**，没有拆到任务级别。真要做需要先做一次详细设计。
