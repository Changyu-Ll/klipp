import js from '@eslint/js';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';
import nextPlugin from '@next/eslint-plugin-next';

/**
 * ESLint 配置（flat config，ESLint 9）
 * ---------------------------------------------------------------------------
 * 这个项目此前没有配置文件，`npm run lint` 会卡在 Next.js 的交互式向导上，
 * 也就是说 lint 从来没真正跑过。
 *
 * 取舍：只开「能抓到真 bug」的规则，不开纯风格规则。
 * 风格问题交给 Prettier / 人工评审；lint 的价值在于抓那些
 * 「类型检查过得去、但运行时会出错或行为不符预期」的写法。
 *
 * 所以刻意**不用** recommended 全集 —— 那里面大量规则是风格偏好，
 * 一次性引入几百条告警只会让人直接关掉 lint，等于没有。
 */
export default [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'eval/node_modules/**',
      'design/**', // 设计稿是独立 HTML，不参与项目 lint
      'design-v2/**', // 同上：设计原型，浏览器里直接打开，不走构建
      'coverage/**',
      '*.min.js',
    ],
  },

  js.configs.recommended,

  /* ---- Node 脚本（.mjs）----
     这些文件跑在 Node 里，需要 Node 全局量。
     不加的话 no-undef 会对每个 console 报一次错，噪音掩盖真问题。 */
  {
    files: ['**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        console: 'readonly',
        process: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        AbortController: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
      },
    },
    rules: {
      // 与 TS 侧保持一致：_ 前缀表示「有意保留但当前不用」
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },

  /* ---- CommonJS 配置文件 ---- */
  {
    files: ['*.js', '*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'readonly', require: 'readonly', __dirname: 'readonly' },
    },
  },

  {
    files: ['**/*.{ts,tsx,mts}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
      globals: {
        console: 'readonly',
        process: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        Buffer: 'readonly',
        Response: 'readonly',
        Request: 'readonly',
        Headers: 'readonly',
        crypto: 'readonly',
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        localStorage: 'readonly',
        HTMLElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLTextAreaElement: 'readonly',
        Element: 'readonly',
        Event: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        getComputedStyle: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        IntersectionObserver: 'readonly',
        ResizeObserver: 'readonly',
        React: 'readonly',
        NodeJS: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      'react-hooks': reactHooks,
    },
    rules: {
      /* ---- TS 交给 tsc 的部分，在 lint 里关掉，避免重复报错 ---- */
      'no-undef': 'off', // TS 自己会查未定义标识符，且更准
      'no-unused-vars': 'off', // 用下面 TS 版本的替代

      /* ---- 能抓到真 bug 的规则 ---- */

      // 声明了却没用 → 往往是重构漏删，或者本该用上的变量忘了用
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],

      // await 一个非 Promise 值：通常意味着忘了给函数加 async，或者调错了函数
      '@typescript-eslint/await-thenable': 'off', // 需要类型信息，见下方 typed 配置

      // Promise 没被 await 也没 catch → 静默失败，最难查的一类 bug
      '@typescript-eslint/no-floating-promises': 'off', // 同上

      // switch 漏 case
      'no-fallthrough': 'error',

      // 条件里写了赋值（if (a = 1)）—— 几乎总是打错了。
      // 但 while ((m = re.exec(s)) !== null) 是 exec 迭代的标准写法，
      // 用 except-parens（默认档）放过带括号的显式赋值，只拦裸赋值。
      'no-cond-assign': ['error', 'except-parens'],

      // 去除控制字符的正则**必须**能匹配控制字符，
      // 这条规则在做输入净化的代码里全是误报。
      'no-control-regex': 'off',

      // 自我比较、常量条件：写错的判断
      'no-self-compare': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],

      // 同一对象字面量里重复的键 → 后者静默覆盖前者
      'no-dupe-keys': 'error',
      'no-dupe-class-members': 'off',
      '@typescript-eslint/no-dupe-class-members': 'error',

      // 正则里的问题
      'no-invalid-regexp': 'error',
      'no-misleading-character-class': 'error',

      // 稀疏数组 [1, , 2] —— 基本都是多打了逗号
      'no-sparse-arrays': 'error',

      // Promise 构造器里用 async 函数 → 里面的 reject 会被吞掉
      'no-async-promise-executor': 'error',

      // 循环里 await（性能陷阱，但种子脚本里是有意为之，所以只警告）
      'no-await-in-loop': 'off',

      // React Hooks 的调用顺序与依赖 —— 依赖写漏会导致读到过期的闭包值，
      // 这类 bug 表现为「点了没反应」或「数据慢一拍」，极难定位
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },

  /* ---- 需要类型信息的规则单独开一段 ----
     这类规则最能抓到真 bug（尤其是 no-floating-promises：
     一个没 await 的 Promise 会静默失败，日志里什么都看不到），
     代价是要跑类型推断，慢一些。只对 src/ 与 app/ 开启。 */
  {
    files: ['src/**/*.{ts,tsx}', 'app/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      // == 与 null 比较是惯用法，其余情况要求 ===
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },

  /* ---- 脚本与测试：放宽 ---- */
  {
    files: ['scripts/**/*.{ts,mjs}', 'tests/**/*.ts', 'eval/**/*.{ts,mjs}'],
    rules: {
      'no-console': 'off',
    },
  },

  /* ---- Next.js 专属规则 ----
     这些抓的是「构建能过、但线上会出问题」的用法，例如：
       no-sync-scripts       同步脚本阻塞首屏渲染
       no-html-link-for-pages 用 <a> 做内部跳转 → 整页刷新，丢掉客户端路由
       no-assign-module-variable / no-duplicate-head 等
     属于真 bug 类别，不是风格偏好，所以值得开。 */
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    plugins: { '@next/next': nextPlugin },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
    },
  },
];
