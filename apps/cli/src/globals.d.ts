// 构建期由 scripts/build.mjs 经 esbuild define 注入内置源包 JSON 文本；
// 源码态（vitest/tsx）下该标识符不存在，builtin provider 用 typeof 探测兜底空包。
declare const __BUILTIN_SOURCES__: string | undefined

export {}
