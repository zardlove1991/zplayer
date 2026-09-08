// @uni-helper/eslint-config(flat config,antfu 系)——uni-app + Vue3 项目预设。
// 存量代码历史上没有可用的 lint 管道(2026-09 审计批次 0):首次接入时纯风格类规则
// 会爆出 4000+ 条格式问题,全部自动修复会污染整个代码库的 diff。因此关闭 stylistic
// (格式/排版类规则整体下线),只保留正确性与疑似 bug 类规则;格式交给编辑器/后续统一格式化。
import uniHelper from '@uni-helper/eslint-config'

export default uniHelper({
  type: 'app',
  stylistic: false,
  ignores: [
    'dist',
    'unpackage',
    'node_modules',
    // 第三方 vendored 播放器组件(项目约定不改动,AGENTS.md 播放器章节),不参与 lint
    'src/uni_modules/**',
  ],
}, {
  files: ['**/*.vue', '**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
  rules: {
    // uni-app 条件编译(#ifdef/#ifndef)按平台裁剪代码,同一文件里保留多个分支
    // 是项目约定(见 checkShowCoverExists 等双分支),不代表死代码。
    'no-unreachable': 'off',
    // 深层链式可选调用在 uni 多端环境里是常态,不过度约束
    'no-console': 'off',
    // 字符串/模板字面量里的特殊空白是有意测试输入(如 BOM 用例),不告警
    'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipRegExps: true }],
    // html.ts 的 re.exec 循环已是括号惯用法但仍触发,且该文件被安全钩子保护不宜改动;
    // 降级保留信号(2026-09 retrofit)
    'no-cond-assign': 'warn',
    // —— 以下为 2026-09 存量接入(retrofit)收敛:一律给出理由,后续分批收紧 ——

    // script setup 里"先在回调引用、后 let 声明"的 timer/handle 模式是闭包惯用法,
    // 回调触发时声明已完成,无 TDZ 风险;存量 46 处不宜一把改写
    'ts/no-use-before-define': ['error', { functions: false, classes: false, variables: false }],
    // uni/vite 混合环境(vite.config 跑 Node、业务跑 webview/浏览器),全局 process/Buffer 合法
    'node/prefer-global/process': 'off',
    'node/prefer-global/buffer': 'off',
    // 存量死代码与 any 清理挂后续批次(见 AUDIT-REMEDIATION-PLAN 批次 5/6),先降级不阻塞管道
    'unused-imports/no-unused-vars': 'warn',
    'ts/no-explicit-any': 'warn',
    'import/no-duplicates': 'warn',
    // 正则解析器(HTML/m3u8)的回溯告警与未用捕获组:算法正确性已由单测覆盖,
    // ReDoS 专项评估挂批次 6(安全收尾),先降级
    'regexp/no-super-linear-backtracking': 'warn',
    'regexp/no-unused-capturing-group': 'warn',
    // uni-app <text> 的内容对空白敏感(阅读器字符宽度探针、装饰标点等按精确内容测量/渲染),
    // 自动折行会改变量测结果 —— 2026-09 该规则自动修复曾把阅读器探针折成多行,
    // 分页字宽全部变大、正文不再铺满(事故#3),整条关闭
    'vue/singleline-html-element-content-newline': 'off',
    // import 排序自动修复在本仓库已两次造成实际破坏:①把测试文件的 import 插进语句中间
    // 造成语法损伤;②把 pages/my 的 #ifdef/#endif 注释与代码拆散,导致 uni 条件编译失败。
    // uni-app 代码库条件编译注释与代码行强耦合,排序类规则弊大于利,整组关闭(事故#3 系列)
    'perfectionist/sort-imports': 'off',
    'perfectionist/sort-named-imports': 'off',
    'perfectionist/sort-exports': 'off',
    'perfectionist/sort-named-exports': 'off',
  },
})
