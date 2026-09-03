/**
 * 业务状态机常量
 * ---------------------------------------------------------------------------
 * 唯一来源：design/klipp-store.js §2（卡片处理阶段）与 §3（知识库语义判定）。
 * 这些是 Klipp 的核心业务语义，不要在 UI 层另立一套。
 *
 * 与 store 的对应关系：
 *   STAGES / STEP / STEP_KEYS / CONF_THRESHOLD / IMPACT / IMPACT_VISIBILITY / RESOLUTION
 *   均与 klipp-store.js 逐字一致。
 *   FAIL_CODES 做了「只扩不改」的扩充：原有 PARSE_LOGIN_REQUIRED 与 PARSE_TOO_SHORT
 *   的 code / label / desc 一字未动，另补 6 个真实抓取会遇到的错误码。
 */

/* ==========================================================================
   卡片处理阶段
   ========================================================================== */

export const STAGES = {
  SUBMITTED: 'submitted',
  PARSING: 'parsing',
  SNAPSHOTTING: 'snapshotting',
  AI: 'ai',
  UNCLASSIFIED: 'unclassified',
  DONE: 'done',
  FAILED: 'failed',
} as const;

export type Stage = (typeof STAGES)[keyof typeof STAGES];

/** 五个独立步骤。PRD 9.2：必须独立存储，单点失败不阻塞其他已成功结果。 */
export const STEP_KEYS = ['meta', 'parse', 'snapshot', 'ai', 'knowledge'] as const;
export type StepKey = (typeof STEP_KEYS)[number];

export const STEP = {
  PENDING: 'pending',
  RUNNING: 'running',
  OK: 'ok',
  FAIL: 'fail',
  SKIPPED: 'skipped',
} as const;

export type StepState = (typeof STEP)[keyof typeof STEP];

export type StepStatus = Record<StepKey, StepState>;

export function initialStepStatus(): StepStatus {
  return {
    meta: STEP.PENDING,
    parse: STEP.PENDING,
    snapshot: STEP.PENDING,
    ai: STEP.PENDING,
    knowledge: STEP.PENDING,
  };
}

/** 步骤在 UI 上的显示名，供「步骤 n/5」与重试按钮使用。 */
export const STEP_LABELS: Record<StepKey, string> = {
  meta: '元数据',
  parse: '正文解析',
  snapshot: '快照',
  ai: 'AI 分析',
  knowledge: '知识入库',
};

/* ==========================================================================
   失败原因码
   --------------------------------------------------------------------------
   前两个来自 klipp-store.js FAIL_CODES，原文保留。
   其余为真实抓取必然遇到的情况 —— demo 里那两个虚构 URL 真抓时会得到
   DNS 失败或 404，如实呈现需要这些码。
   `kept` / `lost` 描述失败时「已保留 vs 缺失」的字段对照，
   对应 PRD 7.2「失败时仍保留已获得信息并可重试」。
   ========================================================================== */

export interface FailCode {
  code: string;
  label: string;
  desc: string;
  /** 该失败下仍然可用的字段 */
  kept: string;
  /** 该失败下缺失的字段 */
  lost: string;
  /** 重试是否有望成功。登录墙类如实标 false，不给用户虚假希望。 */
  retryable: boolean;
}

export const FAIL_CODES = {
  LOGIN_REQUIRED: {
    code: 'PARSE_LOGIN_REQUIRED',
    label: '需登录',
    desc: '页面返回登录墙：正文区被替换为订阅提示，未获取到可用内容。系统不会尝试绕过登录或付费墙限制。',
    kept: 'URL · 标题 · 站点 · 抓取时间',
    lost: '正文 · 摘要 · 标签',
    retryable: false,
  },
  TOO_SHORT: {
    code: 'PARSE_TOO_SHORT',
    label: '解析不完整',
    desc: '正文过短，疑似页面依赖前端渲染或内容被折叠。AI 不会在证据不足时补写事实，摘要返回「不足以总结」。',
    kept: 'URL · 标题 · 站点 · 抓取时间 · 部分正文',
    lost: '完整正文 · 摘要 · 要点',
    retryable: true,
  },
  SSRF_BLOCKED: {
    code: 'FETCH_SSRF_BLOCKED',
    label: '安全策略拦截',
    desc: '目标地址解析到内网或本地地址段，出于安全策略不予抓取。重定向的每一跳都会重新校验。',
    kept: 'URL · 提交时间',
    lost: '标题 · 站点 · 正文 · 摘要 · 标签',
    retryable: false,
  },
  DNS_ERROR: {
    code: 'FETCH_DNS_ERROR',
    label: '域名无法解析',
    desc: '该域名的 DNS 解析失败，站点可能不存在或已下线。',
    kept: 'URL · 提交时间',
    lost: '标题 · 站点 · 正文 · 摘要 · 标签',
    retryable: true,
  },
  HTTP_4XX: {
    code: 'FETCH_HTTP_4XX',
    label: '页面不可访问',
    desc: '服务器返回 4xx，页面可能已删除、地址有误或拒绝了本次请求。',
    kept: 'URL · 站点 · 抓取时间 · HTTP 状态码',
    lost: '标题 · 正文 · 摘要 · 标签',
    retryable: false,
  },
  HTTP_5XX: {
    code: 'FETCH_HTTP_5XX',
    label: '站点服务异常',
    desc: '服务器返回 5xx，属于对方站点的临时故障，稍后重试可能成功。',
    kept: 'URL · 站点 · 抓取时间 · HTTP 状态码',
    lost: '标题 · 正文 · 摘要 · 标签',
    retryable: true,
  },
  TIMEOUT: {
    code: 'FETCH_TIMEOUT',
    label: '抓取超时',
    desc: '在超时时限内未收到完整响应。对方站点响应慢或网络不通。',
    kept: 'URL · 提交时间',
    lost: '标题 · 站点 · 正文 · 摘要 · 标签',
    retryable: true,
  },
  READABILITY_FAILED: {
    code: 'PARSE_READABILITY_FAILED',
    label: '正文抽取失败',
    desc: '页面已取到但正文抽取器无法识别主体内容，通常出现在纯脚本渲染页或非文章类页面。可用「手工粘贴正文」兜底。',
    kept: 'URL · 站点 · 抓取时间 · 原始 HTML 长度',
    lost: '正文 · 摘要 · 标签',
    retryable: true,
  },
} as const satisfies Record<string, FailCode>;

export type FailCodeKey = keyof typeof FAIL_CODES;

const FAIL_BY_CODE: Record<string, FailCode> = Object.fromEntries(
  Object.values(FAIL_CODES).map((f) => [f.code, f]),
);

export function failCodeInfo(code: string | null | undefined): FailCode | null {
  if (!code) return null;
  return FAIL_BY_CODE[code] ?? null;
}

/* ==========================================================================
   分类置信度路由（PRD 7.5）
   ========================================================================== */

export const CONF_THRESHOLD = {
  AUTO_ACCEPT: 0.8,
  NEED_REVIEW: 0.55,
} as const;

export type ConfidenceRoute = 'auto_accept' | 'accept_pending_review' | 'need_user_choice';

export function routeByConfidence(conf: number): ConfidenceRoute {
  if (conf >= CONF_THRESHOLD.AUTO_ACCEPT) return 'auto_accept';
  if (conf >= CONF_THRESHOLD.NEED_REVIEW) return 'accept_pending_review';
  return 'need_user_choice';
}

/* ==========================================================================
   知识库语义判定（差异化核心）
   ========================================================================== */

export const IMPACT = {
  ADD: 'ADD',
  ENRICH: 'ENRICH',
  CONFLICT: 'CONFLICT',
  DUPLICATE: 'DUPLICATE',
  IGNORE: 'IGNORE',
} as const;

export type ImpactType = (typeof IMPACT)[keyof typeof IMPACT];

export const IMPACT_TYPES = Object.values(IMPACT);

export interface ImpactVisibility {
  layer: 'L0' | 'L1+L2' | 'L2' | 'L3';
  inChangeFeed: boolean;
  defaultOpen: boolean;
  needsAction: boolean;
  silent: boolean;
}

/**
 * 界面可见度与「是否需要人的判断」成正比，而非与发生频率成正比。
 * DUPLICATE 发生最多但最不该被看到；CONFLICT 最少但必须不可忽略。
 */
export const IMPACT_VISIBILITY: Record<ImpactType, ImpactVisibility> = {
  ADD: { layer: 'L1+L2', inChangeFeed: true, defaultOpen: false, needsAction: false, silent: false },
  ENRICH: { layer: 'L2', inChangeFeed: true, defaultOpen: false, needsAction: false, silent: false },
  CONFLICT: { layer: 'L3', inChangeFeed: true, defaultOpen: true, needsAction: true, silent: false },
  DUPLICATE: { layer: 'L0', inChangeFeed: false, defaultOpen: false, needsAction: false, silent: true },
  IGNORE: { layer: 'L0', inChangeFeed: false, defaultOpen: false, needsAction: false, silent: true },
};

/* ==========================================================================
   冲突裁定的三个出口 + 一个弱化出口
   --------------------------------------------------------------------------
   三个主出口视觉与权重必须相等。COEXIST 不是次要选项 ——
   真实知识冲突多数不是对错问题而是适用条件问题，
   只给「采纳新的 / 保留旧的」会逼用户做假决策。
   ========================================================================== */

export const RESOLUTION = {
  ADOPT_NEW: 'adopt_new',
  KEEP_OLD: 'keep_old',
  COEXIST: 'coexist',
  DEFER: 'defer',
} as const;

export type Resolution = (typeof RESOLUTION)[keyof typeof RESOLUTION];

/** 三个等权主出口。DEFER 不在其中，它是弱化出口。 */
export const PRIMARY_RESOLUTIONS: Resolution[] = [
  RESOLUTION.ADOPT_NEW,
  RESOLUTION.KEEP_OLD,
  RESOLUTION.COEXIST,
];

/* ==========================================================================
   知识块分区
   --------------------------------------------------------------------------
   前三个与 eval/judge-prompt.md §3 的 new_block.section 枚举严格一致，
   模型只能写入这三个区。
   ========================================================================== */

export const BLOCK_SECTIONS = ['核心知识', '方法与实践', '案例与证据'] as const;
export type BlockSection = (typeof BLOCK_SECTIONS)[number];

/** 知识库全页的六段结构。后三段是派生视图，不是模型可写入的区。 */
export const KB_PAGE_SECTIONS = [
  '类别概览',
  '核心知识',
  '方法与实践',
  '案例与证据',
  '分歧与待验证',
  '最近更新',
] as const;

/* ==========================================================================
   引用精度
   --------------------------------------------------------------------------
   约束是不对称的：
   - 种子数据允许 source_only（部分历史来源没有可抓取的 URL，不为它编造段落号）
   - 运行时新入库的知识块强制 chunk 级，引用覆盖率必须 100%，不达标不写入
   ========================================================================== */

export const CITATION_LEVEL = {
  CHUNK: 'chunk',
  SOURCE_ONLY: 'source_only',
} as const;

export type CitationLevel = (typeof CITATION_LEVEL)[keyof typeof CITATION_LEVEL];

/** 知识块的变更标记，驱动版本 diff 的视觉呈现。 */
export const CHANGE_TYPE = {
  ADD: 'ADD',
  ENRICH: 'ENRICH',
  REVISED: 'REVISED',
  ARCHIVED: 'ARCHIVED',
} as const;

export type ChangeType = (typeof CHANGE_TYPE)[keyof typeof CHANGE_TYPE];

/** 三类标签，固定不扩展。 */
export const TAG_KINDS = ['topic', 'form', 'use'] as const;
export type TagKind = (typeof TAG_KINDS)[number];

export const TAG_KIND_LABELS: Record<TagKind, string> = {
  topic: '主题对象',
  form: '知识形态',
  use: '使用场景',
};
