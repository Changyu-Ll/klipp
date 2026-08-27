/* ==========================================================================
   Klipp · Store（状态机 + 数据层）
   --------------------------------------------------------------------------
   本文件是整个 demo 的唯一数据源与唯一状态机定义。

   ★ 给后续开发者 / AI 的阅读指引 ★

   1. 本文件所有 `mockApi.*` 函数就是未来真实后端 API 的**接口形状**。
      真实现时只需替换函数体，不需要改调用方与数据结构。
      每个 mock 函数上方都标注了 [真实现] 说明该接什么。

   2. 状态机定义集中在 §2（卡片处理阶段）与 §3（知识库语义判定）。
      这两处是 Klipp 的核心业务逻辑，不要散写到 UI 层。

   3. 数据模型见 §1，字段命名与 PRD 第 9 章数据模型一致。

   4. 本 demo 未覆盖的功能见 klipp-spec.md 的「范围边界」章节，
      不要照着本文件的空缺去推断产品不需要那些功能。
   ========================================================================== */

/* ==========================================================================
   §1 数据模型
   --------------------------------------------------------------------------
   与 PRD 第 9 章对应。demo 用内存对象，真实现用关系数据库。
   ========================================================================== */

/**
 * SourceCard 来源卡片
 * @typedef {Object} SourceCard
 * @property {string}  id
 * @property {string}  url            原始 URL
 * @property {string}  site           站点域名
 * @property {string}  title          标题（解析所得，非 AI 生成）
 * @property {string}  summaryShort   一句话摘要（AI，≤60 汉字）
 * @property {string[]} points        干货要点，每项形如 "结论文本::¶7"（AI，带原文依据）
 * @property {string}  categoryId     主类别 ID（唯一）
 * @property {number}  categoryConf   分类置信度 0-1
 * @property {Object}  tags           { topic:[], form:[], use:[] }
 * @property {string}  stage          处理阶段，见 §2 STAGES
 * @property {Object}  stepStatus     分步骤独立状态，见 §2 STEP_KEYS
 * @property {string}  failReason     失败原因码，见 §2 FAIL_CODES
 * @property {Object[]} impacts       对知识库的影响 [{type,blockTitle,kbId}]，type 见 §3
 * @property {boolean} isDemoData     true = 降级生成的演示数据（非预置库真实内容）
 * @property {number}  createdAt
 */

/**
 * KnowledgeBase 类别知识库
 * @typedef {Object} KnowledgeBase
 * @property {string} id
 * @property {string} name
 * @property {number} version        当前版本号
 * @property {number} itemCount      知识条目数（计数器，L1 连线抵达时 +1）
 * @property {number} sourceCount    来源卡片数
 * @property {Object[]} blocks       知识块 [{id,section,title,body,cites:[],changeType}]
 * @property {Object[]} disputes     分歧项，见 §3 DISPUTE
 * @property {Object[]} versions     版本历史 [{v,summary,counts,at}]
 * @property {number} unread         未读裁定数（仅 CONFLICT 累加）
 */


/* ==========================================================================
   §2 卡片处理状态机（核心业务逻辑之一）
   --------------------------------------------------------------------------
   PRD 5.2 状态机 + 9.2「必须独立存储的状态」。
   要点：每个步骤状态独立，单点失败不阻塞其他已成功结果。
   ========================================================================== */

/** 处理阶段。UI 的卡片视觉状态由此派生，不要在 UI 层另立一套。 */
const STAGES = {
  SUBMITTED:    'submitted',      // 已提交，尚未开始
  PARSING:      'parsing',        // 解析中（抓取正文）
  SNAPSHOTTING: 'snapshotting',   // 快照中（截图 + 正文快照）
  AI:           'ai',             // AI 处理中（摘要/分类/标签）
  UNCLASSIFIED: 'unclassified',   // 待分类确认（置信度 < 0.55 时进入，需人确认）
  DONE:         'done',           // 卡片已完成
  FAILED:       'failed',         // 解析失败（仍保留已获得字段）
};

/** 五个独立步骤。对应 PRD 9.2，每步可单独重试。 */
const STEP_KEYS = ['meta', 'parse', 'snapshot', 'ai', 'knowledge'];

/** 步骤状态取值 */
const STEP = { PENDING: 'pending', RUNNING: 'running', OK: 'ok', FAIL: 'fail', SKIPPED: 'skipped' };

/** 失败原因码。真实现时由抓取服务返回。 */
const FAIL_CODES = {
  LOGIN_REQUIRED: { code: 'PARSE_LOGIN_REQUIRED', label: '需登录',      desc: '页面返回登录墙：正文区被替换为订阅提示，未获取到可用内容。系统不会尝试绕过登录或付费墙限制。' },
  TOO_SHORT:      { code: 'PARSE_TOO_SHORT',      label: '解析不完整', desc: '正文过短，疑似页面依赖前端渲染或内容被折叠。AI 不会在证据不足时补写事实，摘要返回「不足以总结」。' },
};

/** 分类置信度路由阈值（PRD 7.5 建议默认规则） */
const CONF_THRESHOLD = {
  AUTO_ACCEPT: 0.80,   // ≥ 自动采用
  NEED_REVIEW: 0.55,   // ≥ 采用但标记待确认；< 则要求用户选择或新建
};

/**
 * 阶段推进顺序。demo 用定时器串行推进；
 * [真实现] 应由后台任务队列驱动，各步骤可并行、可独立重试。
 */
const STAGE_FLOW = [
  { stage: STAGES.PARSING,      step: 'parse',     ms: 900,  note: '正在抓取正文' },
  { stage: STAGES.SNAPSHOTTING, step: 'snapshot',  ms: 700,  note: '正在保存快照' },
  { stage: STAGES.AI,           step: 'ai',        ms: 1100, note: '正在生成摘要与标签' },
];


/* ==========================================================================
   §3 知识库语义判定状态机（核心业务逻辑之二，Klipp 的差异化所在）
   --------------------------------------------------------------------------
   PRD 7.8。新卡片进入类别后，AI 必须把输出划分为以下五类之一。
   ★ 关键设计：可见度与「是否需要人的判断」成正比，而非与发生频率成正比。★
   ========================================================================== */

const IMPACT = {
  ADD:       'ADD',        // 新增且有独立价值 → L1 连线 + L2 变更流 + 卡片 chip
  ENRICH:    'ENRICH',     // 补充已有知识的条件/例子/证据 → L2 变更流（约 ADD 的 60% 重量）
  CONFLICT:  'CONFLICT',   // 与已有结论冲突 → L3 挂未读角标，不自动覆盖，必须人裁定
  DUPLICATE: 'DUPLICATE',  // 语义重复 → L0 静默，仅追加来源引用
  IGNORE:    'IGNORE',     // 广告/无实质信息 → L0 静默，但必须附 AI 理由（静默≠不可审计）
};

/** 各判定的界面可见度层级。UI 据此决定展示位置与是否打断用户。 */
const IMPACT_VISIBILITY = {
  ADD:       { layer: 'L1+L2', inChangeFeed: true,  defaultOpen: false, needsAction: false, silent: false },
  ENRICH:    { layer: 'L2',    inChangeFeed: true,  defaultOpen: false, needsAction: false, silent: false },
  CONFLICT:  { layer: 'L3',    inChangeFeed: true,  defaultOpen: true,  needsAction: true,  silent: false },
  DUPLICATE: { layer: 'L0',    inChangeFeed: false, defaultOpen: false, needsAction: false, silent: true  },
  IGNORE:    { layer: 'L0',    inChangeFeed: false, defaultOpen: false, needsAction: false, silent: true  },
};

/**
 * 冲突裁定的三个出口。
 * ★ 三者视觉与权重相等 ★ —— 真实知识冲突多数不是对错问题而是适用条件问题，
 * 只给「采纳新的 / 保留旧的」二选一会逼用户做假决策，故必须有第三出口。
 */
const RESOLUTION = {
  ADOPT_NEW:   'adopt_new',    // 采纳新结论，旧结论归档为历史版本
  KEEP_OLD:    'keep_old',     // 保留旧结论，新证据记入分歧区
  COEXIST:     'coexist',      // 两者并存并标注适用条件（推荐）
  DEFER:       'defer',        // 暂不决定 —— 分歧保留，不会自动消失
};


/* ==========================================================================
   §4 预置数据
   --------------------------------------------------------------------------
   全部为真实来源与真实技术论断，无占位文本。
   [真实现] 这些内容应由「网页抓取 + LLM 摘要/分类/标签」产生，
            见 mockApi.fetchAndParse / mockApi.aiAnalyze。
   ========================================================================== */

/** 预置链接库：粘贴库内 URL 会得到这里的真实内容 */
const SEED_LINKS = [
  {
    url: 'https://www.anthropic.com/engineering/building-effective-agents',
    site: 'anthropic.com',
    title: 'Building effective agents：从 workflow 到 agent 的取舍',
    summaryShort: '先问「步骤能否枚举」，再决定要不要 agent。',
    points: [
      '当任务所需步骤可以被预先枚举时，用固定 workflow 组合即可；只有边界不可枚举时才需要 agent。::¶7',
      '链式、路由式与自主式三种编排的失败定位成本依次上升，选择应从最简一档开始。::¶11',
      'agent 的自主性只在「失败可被廉价回滚」的前提下才是安全的。::¶9',
      '复杂框架往往在早期掩盖问题；建议先用直接的模型调用把链路跑通。::¶3',
      '工具设计的质量对 agent 表现的影响大于提示词微调。::¶14',
    ],
    categoryId: 'kb-product', categoryConf: 0.88,
    tags: { topic: ['Agent 编排', '工具设计'], form: ['方法论'], use: ['产品设计', '方案评审'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-product', section: '核心知识', blockTitle: 'workflow 与 agent 的选择边界',
        body: '当任务所需步骤可以被预先枚举时，用固定 workflow 组合即可，可预测、可测试、成本可控。只有在任务边界不可预先枚举、且单步失败可被廉价回滚时，才值得付出 agent 自主性带来的不确定性代价。把「能不能枚举步骤」作为第一道判据，比讨论用哪个框架更有效。',
        cite: 'anthropic.com · Building effective agents ¶7' },
      { type: IMPACT.ADD, kbId: 'kb-product', section: '方法与实践', blockTitle: '三类编排模式的失败成本对比',
        body: '链式 workflow 的失败成本最低但表达力有限；带路由的 workflow 在保持可测试性的同时覆盖多分支；自主 agent 表达力最强但失败定位成本最高。选择顺序应当从左到右，只在前者明确不够用时才右移一档。',
        cite: 'anthropic.com · Building effective agents ¶11' },
      { type: IMPACT.ENRICH, kbId: 'kb-product', targetBlock: 'Eval 驱动迭代：没有评测集就没有迭代方向',
        body: '评测集必须先覆盖真实失败模式。若评测集与线上分布脱节，eval 分数提升不反映线上表现——这也是「线下线上不一致」的最常见原因。',
        cite: 'anthropic.com · Building effective agents ¶3' },
      { type: IMPACT.DUPLICATE, kbId: 'kb-product', reason: '「agent 与 workflow 的区别」已存在，仅追加来源引用' },
      { type: IMPACT.IGNORE,    kbId: 'kb-product', reason: '页脚订阅区块与推荐阅读，无实质知识点' },
    ],
  },
  {
    url: 'https://platform.openai.com/docs/guides/prompt-caching',
    site: 'platform.openai.com',
    title: 'Prompt caching 的定价结构与产品化取舍',
    summaryShort: '缓存命中的输入 token 按显著折扣计费，改变了长上下文的成本结构。',
    points: [
      '缓存命中的输入 token 按显著折扣计费，且缓存前缀可在多次请求间复用。::¶2',
      '对总量数十万 token 以内、更新不频繁的语料，全量注入加缓存在工程复杂度上优于自建检索链路。::¶5',
      '不需维护切块策略、embedding 版本、向量库和重排序器。::¶6',
    ],
    categoryId: 'kb-product', categoryConf: 0.83,
    tags: { topic: ['长上下文', 'RAG'], form: ['数据'], use: ['方案评审'] },
    // ★ 这一条会触发 CONFLICT —— demo 的主展示冲突
    impacts: [
      { type: IMPACT.CONFLICT, kbId: 'kb-product', disputeId: 'dispute-rag' },
    ],
  },
  {
    url: 'https://arxiv.org/abs/2309.06180',
    site: 'arxiv.org',
    title: 'Efficient Memory Management for LLM Serving with PagedAttention',
    summaryShort: '以分页方式管理 KV Cache，把显存碎片浪费压到个位数百分比。',
    points: [
      '借操作系统虚拟内存分页思想管理 KV Cache，显存碎片从约 60-80% 降至 4% 以下。::¶3',
      '块级共享使并行采样与 beam search 的显存开销大幅下降。::¶5',
    ],
    categoryId: 'kb-infra', categoryConf: 0.94,
    tags: { topic: ['KV Cache', '显存优化'], form: ['论文'], use: ['方案评审', '面试准备'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-infra', section: '核心知识', blockTitle: '分页管理 KV Cache 消除显存碎片',
        body: '借操作系统虚拟内存的分页思想管理 KV Cache，把显存碎片带来的浪费从约 60-80% 压到 4% 以下，从而在同等显存下显著提升可并发的请求数。块级共享还让并行采样与 beam search 的显存开销大幅下降。',
        cite: 'arxiv.org · PagedAttention ¶3' },
    ],
  },
  {
    url: 'https://blog.vllm.ai/2025/01/27/v1-alpha-release.html',
    site: 'blog.vllm.ai',
    title: 'vLLM V1：核心架构重构与调度器解耦',
    summaryShort: '调度器与执行器解耦后，连续批处理的调度开销显著下降。',
    points: [
      '调度器与执行器解耦，CPU 侧调度开销不再阻塞 GPU 执行。::¶4',
      '统一的调度抽象让 chunked prefill 与解码可在同一批次内混合。::¶7',
    ],
    categoryId: 'kb-infra', categoryConf: 0.91,
    tags: { topic: ['连续批处理'], form: ['工具'], use: ['方案评审'] },
    impacts: [
      { type: IMPACT.ENRICH, kbId: 'kb-infra', targetBlock: '分页管理 KV Cache 消除显存碎片',
        body: '补充工程条件：调度器与执行器解耦后，CPU 侧调度开销不再阻塞 GPU，分页带来的吞吐收益才能真正兑现。',
        cite: 'blog.vllm.ai · vLLM V1 ¶4' },
    ],
  },
  {
    url: 'https://arxiv.org/abs/2306.05685',
    site: 'arxiv.org',
    title: 'Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena',
    summaryShort: '强模型评判与人类偏好一致率可达 80% 以上，与人类标注者之间的一致率相当。',
    points: [
      '强模型作为评判者与人类偏好一致率达 80% 以上。::¶4',
      '该一致率是在粗粒度成对偏好任务上测得。::¶6',
    ],
    categoryId: 'kb-eval', categoryConf: 0.92,
    tags: { topic: ['LLM-as-a-Judge'], form: ['论文'], use: ['评测体系设计', '面试准备'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-eval', section: '核心知识', blockTitle: 'LLM-as-a-Judge 与人类偏好的一致率',
        body: '强模型作为评判者与人类偏好的一致率可达 80% 以上，与人类标注者之间的一致率相当。需注意该数据是在粗粒度成对偏好任务上测得的。',
        cite: 'arxiv.org · Judging LLM-as-a-Judge ¶4' },
    ],
  },
  {
    url: 'https://arxiv.org/abs/2307.03172',
    site: 'arxiv.org',
    title: 'Lost in the Middle: How Language Models Use Long Contexts',
    summaryShort: '模型对上下文中部信息的利用率显著低于首尾，呈 U 形曲线。',
    points: [
      '把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。::¶4',
      '该现象在标称支持极长上下文的模型上同样存在。::¶6',
    ],
    categoryId: 'kb-product', categoryConf: 0.86,
    tags: { topic: ['长上下文'], form: ['论文'], use: ['方案评审'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-product', section: '核心知识', blockTitle: '上下文中部信息利用率显著低于首尾',
        body: '在多文档问答任务中，把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。因此无论采用哪种上下文供给方案，都应避免把关键信息置于长上下文中部。',
        cite: 'arxiv.org · Lost in the Middle ¶4' },
    ],
  },
  {
    url: 'https://hamel.dev/blog/posts/evals/',
    site: 'hamel.dev',
    title: 'Your AI product needs evals',
    summaryShort: '没有评测闭环，模型选择与提示词优化都无从判断方向。',
    points: [
      '先用真实失败样本构建小而准的评测集，再谈提示词优化与模型替换。::¶3',
      '自动化评测之前应先人工审阅 50-100 条真实输出并归类失败模式。::¶8',
    ],
    categoryId: 'kb-product', categoryConf: 0.87,
    tags: { topic: ['Eval 驱动迭代'], form: ['方法论'], use: ['产品设计'] },
    impacts: [
      { type: IMPACT.ENRICH, kbId: 'kb-product', targetBlock: 'Eval 驱动迭代：没有评测集就没有迭代方向',
        body: '追加实践路径：自动化评测之前应先人工审阅 50-100 条真实输出并归类失败模式，跳过这一步直接上自动 judge，通常会得到一个测不出真实问题的高分。',
        cite: 'hamel.dev · Your AI product needs evals ¶8' },
    ],
  },
  {
    url: 'https://www.anthropic.com/research/challenges-evaluating-ai-systems',
    site: 'anthropic.com',
    title: 'Challenges in evaluating AI systems',
    summaryShort: '模型评判存在位置偏见、冗长偏好与自我偏好，且不能通过提高评判模型能力自动消除。',
    points: [
      '位置偏见、冗长偏好、自我偏好在细粒度区分场景中会掩盖真实差异。::¶5',
      '评测设计本身是需持续投入的工程工作，不存在「换个更强的 judge 就解决」的捷径。::¶9',
    ],
    categoryId: 'kb-eval', categoryConf: 0.89,
    tags: { topic: ['基准污染', '人类偏好对齐'], form: ['观点'], use: ['评测体系设计'] },
    // 触发 kb-eval 的次要冲突
    impacts: [
      { type: IMPACT.CONFLICT, kbId: 'kb-eval', disputeId: 'dispute-judge' },
    ],
  },
  {
    url: 'https://applied-llms.org/',
    site: 'applied-llms.org',
    title: 'What We Learned from a Year of Building with LLMs',
    summaryShort: '一年实践的教训：评测先行、把提示词当代码管理、别过早引入复杂编排。',
    points: [
      '提示词需要版本、变更记录与回归测试，应按代码方式管理。::¶12',
      '过早引入复杂编排框架会掩盖真实问题。::¶15',
    ],
    categoryId: 'kb-product', categoryConf: 0.85,
    tags: { topic: ['Eval 驱动迭代'], form: ['案例'], use: ['产品设计'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-product', section: '核心知识', blockTitle: '提示词应当按代码方式管理',
        body: '提示词需要版本、变更记录与回归测试。把提示词散落在代码字符串或配置面板里，会让「上周还好用」的问题无法归因。',
        cite: 'applied-llms.org · What We Learned ¶12' },
    ],
  },
  {
    url: 'https://kipp.ly/transformer-inference-arithmetic/',
    site: 'kipp.ly',
    title: 'Transformer Inference Arithmetic：从 FLOPs 到显存带宽的估算',
    summaryShort: '解码阶段受显存带宽而非算力约束，由此可反推批大小与吞吐上界。',
    points: [
      '解码阶段是显存带宽受限而非算力受限。::¶5',
      '由带宽与模型规模可反推批大小与吞吐的理论上界。::¶8',
    ],
    categoryId: 'kb-infra', categoryConf: 0.90,
    tags: { topic: ['显存优化'], form: ['方法论'], use: ['面试准备'] },
    impacts: [
      { type: IMPACT.ENRICH, kbId: 'kb-infra', targetBlock: '分页管理 KV Cache 消除显存碎片',
        body: '补充估算依据：解码阶段受显存带宽而非算力约束，因此显存效率的提升可直接换算为吞吐提升的上界。',
        cite: 'kipp.ly · Transformer Inference Arithmetic ¶5' },
    ],
  },
  {
    url: 'https://lmsys.org/blog/2024-01-17-sglang/',
    site: 'lmsys.org',
    title: 'SGLang RadixAttention：以前缀树复用 KV Cache',
    summaryShort: '用基数树在请求间自动复用共享前缀的 KV Cache。',
    points: [
      '以基数树组织 KV Cache，跨请求自动复用共享前缀。::¶4',
      '在多轮对话与少样本提示场景收益最明显。::¶7',
    ],
    categoryId: 'kb-infra', categoryConf: 0.93,
    tags: { topic: ['KV Cache'], form: ['工具'], use: ['方案评审'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-infra', section: '方法与实践', blockTitle: '以前缀树跨请求复用 KV Cache',
        body: '用基数树组织 KV Cache，使共享前缀在请求之间自动复用，无需应用层显式声明。在多轮对话与少样本提示场景下收益最明显。',
        cite: 'lmsys.org · SGLang RadixAttention ¶4' },
    ],
  },
  {
    url: 'https://join.qq.com/campus.html',
    site: 'join.qq.com',
    title: '腾讯 2027 校园招聘 · AI 产品经理岗位职责与要求',
    summaryShort: 'AI 产品经理岗要求具备模型能力理解、数据链路设计与评测体系搭建经验。',
    points: [
      '岗位要求包含对模型能力边界的理解与评测方案设计。::¶2',
      '强调数据链路与效果归因能力。::¶4',
    ],
    categoryId: 'kb-career', categoryConf: 0.90,
    tags: { topic: ['AI PM 岗位画像'], form: ['数据'], use: ['投递决策'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-career', section: '核心知识', blockTitle: 'AI 产品经理岗的能力要求重心',
        body: '岗位要求集中在三处：对模型能力边界的理解、数据链路设计、评测体系与效果归因。相比传统 PM，更看重能否把模型能力翻译成可验证的产品指标。',
        cite: 'join.qq.com · 2027 校园招聘 ¶2' },
    ],
  },
  {
    url: 'https://www.nowcoder.com/discuss/early-batch-2027',
    site: 'nowcoder.com',
    title: '2027 届提前批时间线与各厂节奏整理',
    summaryShort: '按批次汇总各厂提前批开启与截止时间，含面试轮次与发放节奏。',
    points: [
      '提前批多在 6-8 月开启，与正式批的简历库通常不互通。::¶3',
      'AI 岗位普遍增加一轮技术方案讨论。::¶6',
      '建议按「目标岗位匹配度」而非「公司排名」决定投递顺序。::¶9',
    ],
    // ★ 这一条置信度低，会触发「待分类确认」路径
    categoryId: 'kb-career', categoryConf: 0.62,
    categoryCandidates: [
      { id: 'kb-career',  conf: 0.62, why: '正文大量出现「提前批」「简历投递」「面试轮次」，且明确讨论 AI 岗位的筛选差异，与该类别既有的岗位画像与时间线条目主题一致。' },
      { id: 'kb-product', conf: 0.21, why: '文中「技术方案讨论」「评测与数据链路」等表述与该类别的 Eval 驱动迭代条目有词面重叠，但正文主体是招聘流程而非产品方法，主题匹配度偏低。' },
      { id: 'kb-eval',    conf: 0.09, why: '仅因「考察对评测的理解」一句触发，全文无评测方法本身的论述，归入此类会稀释该类别的知识密度。' },
    ],
    tags: { topic: ['提前批时间线'], form: ['数据'], use: ['投递决策'] },
    impacts: [
      { type: IMPACT.ADD, kbId: 'kb-career', section: '案例与证据', blockTitle: '2027 届提前批的时间窗口与投递策略',
        body: '提前批多在 6-8 月开启，与正式批的简历库通常不互通，因此提前批失败不必然影响正式批。AI 岗位普遍增加一轮技术方案讨论，考察对评测与数据链路的理解。投递顺序应按目标岗位匹配度而非公司排名决定。',
        cite: 'nowcoder.com · 2027 届提前批时间线 ¶3' },
    ],
  },
  {
    url: 'https://research.example-sec.com/report/2026h1',
    site: 'research.example-sec.com',
    title: '2026 上半年 AI 算力产业链跟踪',
    // ★ 这一条会触发「解析失败 · 需登录」路径
    failCode: 'LOGIN_REQUIRED',
    categoryId: null, categoryConf: 0,
    tags: { topic: [], form: [], use: [] },
    impacts: [],
  },
  {
    url: 'https://zhuanlan.zhihu.com/p/ic-to-ai-infra',
    site: 'zhuanlan.zhihu.com',
    title: '集成电路背景转 AI Infra 的准备路径复盘',
    // ★ 这一条会触发「解析不完整」路径
    failCode: 'TOO_SHORT',
    categoryId: 'kb-career', categoryConf: 0.71,
    tags: { topic: [], form: [], use: [] },
    impacts: [],
  },
];

/** 类别初始定义 */
const SEED_CATEGORIES = [
  { id: 'kb-infra',   name: 'LLM 推理与服务化' },
  { id: 'kb-eval',    name: '模型评测方法论' },
  { id: 'kb-product', name: 'AI 产品设计与 Agent 落地' },
  { id: 'kb-career',  name: '2027 秋招 · AI 产品 / Infra' },
];

/** 分歧项定义。两侧论断都成立但条件不同 —— 这是真冲突而非误判。 */
const SEED_DISPUTES = {
  'dispute-rag': {
    id: 'dispute-rag', kbId: 'kb-product', status: 'open',
    topic: '在中小规模私有语料上，长上下文直接注入能否替代分块 RAG？',
    old: {
      label: '既有结论', version: 'v3', citedBy: 4, adoptedAt: '3 天前',
      body: '分块检索仍是私有语料问答的默认方案。即使模型标称支持极长上下文，其对上下文中部信息的利用率显著低于首尾——在多文档问答任务中，把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。因此应当通过检索把相关片段提到上下文前部，而不是依赖模型自己在长上下文中定位。',
      quote: 'We find that performance is often highest when relevant information occurs at the beginning or end of the input context, and significantly degrades when models must access relevant information in the middle of long contexts.',
      source: 'arxiv.org · Lost in the Middle', para: '¶4',
    },
    new: {
      label: '新证据', at: '今日抓取',
      body: '随着 prompt caching 将重复前缀的输入成本降低一个数量级、且长上下文模型在 needle-in-a-haystack 类检索任务上已接近饱和，对总量在数十万 token 以内、更新不频繁的语料，直接全量注入加缓存的方案在工程复杂度、召回上限和端到端延迟三个维度上同时优于自建分块检索链路——不需要维护切块策略、embedding 模型版本、向量库和重排序器。',
      quote: '缓存命中的输入 token 按显著折扣计费，且缓存前缀可在多次请求间复用，使重复提交同一长上下文的边际成本大幅下降。',
      source: 'platform.openai.com · Prompt caching', para: '¶2',
    },
    why: '两侧论断都成立，但成立的条件不同——「中部信息利用率下降」是关于模型注意力分布的实验发现，「全量注入更优」是关于工程总成本的权衡结论。前者不因缓存降价而失效，后者不因 U 形曲线而不成立。因此这不是一个「谁对谁错」的问题。',
    /* 三个出口各自产生不同后果。UI 不应硬编码这些文案。 */
    outcomes: {
      [RESOLUTION.COEXIST]: {
        label: '两者并存并标注适用条件', recommended: true,
        effect: '新增 1 条适用条件知识\n4 个引用块自动挂条件说明',
        newBlock: {
          section: '核心知识', title: '适用条件分野：长上下文注入与分块检索的选择',
          body: '语料小于约 20 万 token 且月级以下更新频率 → 优先全量注入加 prompt caching；语料规模更大、需要精确溯源到具体段落、或对首字延迟敏感 → 仍需分块检索。两种方案下都应避免把关键信息放在上下文中部。',
          cite: '两侧共 2 张来源卡片',
        },
        versionSummary: '裁定分歧：新增长上下文与分块检索的适用条件分野',
      },
      [RESOLUTION.ADOPT_NEW]: {
        label: '采纳新结论', recommended: false,
        effect: '4 个引用块需重新校验\n旧结论进入版本历史',
        newBlock: {
          section: '核心知识', title: '中小规模语料优先全量注入加缓存',
          body: '对总量数十万 token 以内、更新不频繁的语料，直接全量注入加 prompt caching 在工程复杂度、召回上限与端到端延迟三方面优于自建分块检索链路。旧的「分块检索为默认方案」结论已归档至版本历史。',
          cite: 'platform.openai.com · Prompt caching ¶2',
        },
        archiveBlock: '上下文中部信息利用率显著低于首尾',
        versionSummary: '裁定分歧：采纳全量注入结论，旧结论归档',
      },
      [RESOLUTION.KEEP_OLD]: {
        label: '保留旧结论', recommended: false,
        effect: '核心知识不变\n新证据保留在分歧区备查',
        newBlock: null,
        versionSummary: '裁定分歧：保留分块检索结论，新证据记入分歧区',
      },
    },
  },
  'dispute-judge': {
    id: 'dispute-judge', kbId: 'kb-eval', status: 'open',
    topic: 'LLM-as-a-Judge 能否替代人工标注作为主要评测手段？',
    old: {
      label: '既有结论', version: 'v4', citedBy: 2, adoptedAt: '5 天前',
      body: '强模型作为评判者与人类偏好的一致率可达 80% 以上，与人类标注者之间的一致率相当。因此在多数场景下，LLM-as-a-Judge 可以作为可扩展、可解释的人类偏好近似，替代大规模人工标注。',
      quote: 'We find that strong LLM judges like GPT-4 can match both controlled and crowdsourced human preferences well, achieving over 80% agreement.',
      source: 'arxiv.org · Judging LLM-as-a-Judge', para: '¶4',
    },
    new: {
      label: '新证据', at: '今日抓取',
      body: '模型评判存在系统性偏差：位置偏见（偏好先出现的答案）、冗长偏好（偏好更长回答）、自我偏好（偏好与自身风格相近的输出）。这些偏差在需细粒度区分的场景中会掩盖真实差异，且不能通过提高评判模型能力自动消除。评测设计本身是需持续投入的工程工作。',
      quote: '评测设计本身是一项需要持续投入的工程工作，不存在「换个更强的 judge 就解决」的捷径。',
      source: 'anthropic.com · Challenges in evaluating AI systems', para: '¶9',
    },
    why: '一致率与偏差批评并不互斥：80% 是在粗粒度成对偏好任务上测得，偏差批评主要针对细粒度、同质化候选之间的区分。两者描述的是不同任务难度下的表现。',
    outcomes: {
      [RESOLUTION.COEXIST]: {
        label: '两者并存并标注适用条件', recommended: true,
        effect: '新增 1 条适用条件知识\n2 个引用块自动挂条件说明',
        newBlock: {
          section: '核心知识', title: '适用条件分野：judge 的可用范围取决于任务粒度',
          body: '粗粒度成对偏好任务 → LLM-as-a-Judge 可作为人工标注的可扩展近似；细粒度、同质化候选之间的区分 → 必须先在本任务上实测 judge 与人工的一致率，并配合位置交换与长度归一化去偏。缺失证据：去偏手段能把偏差压到什么水平。',
          cite: '两侧共 2 张来源卡片',
        },
        versionSummary: '裁定分歧：新增 judge 可用范围的任务粒度判据',
      },
      [RESOLUTION.ADOPT_NEW]: {
        label: '采纳新结论', recommended: false,
        effect: '2 个引用块需重新校验\n旧结论进入版本历史',
        newBlock: {
          section: '核心知识', title: 'judge 偏差不可通过提升模型能力消除',
          body: '位置偏见、冗长偏好与自我偏好是系统性偏差，不能通过换更强的评判模型自动消除。评测设计需持续投入工程资源。原「80% 一致率即可替代人工标注」结论已归档。',
          cite: 'anthropic.com · Challenges in evaluating AI systems ¶9',
        },
        archiveBlock: 'LLM-as-a-Judge 与人类偏好的一致率',
        versionSummary: '裁定分歧：采纳偏差批评，旧一致率结论归档',
      },
      [RESOLUTION.KEEP_OLD]: {
        label: '保留旧结论', recommended: false,
        effect: '核心知识不变\n新证据保留在分歧区备查',
        newBlock: null,
        versionSummary: '裁定分歧：保留一致率结论，偏差批评记入分歧区',
      },
    },
  },
};

/** 知识库初始内容（模拟已积累一段时间的状态） */
const SEED_KB_CONTENT = {
  'kb-product': {
    version: 5, itemCount: 19, sourceCount: 6,
    overview: '这一类别汇集了把 LLM 能力落地为可交付产品的判断依据，主线有三条：编排形态的选择（固定 workflow 与自主 agent 的边界）、评测先行的迭代方式（没有 eval 就没有迭代方向）、以及上下文供给策略（检索、长上下文与缓存之间的成本权衡）。来源以一线实践复盘为主，因此结论偏工程取舍，适用条件比普适定律更重要。',
    blocks: [
      { section: '核心知识', title: 'Eval 驱动迭代：没有评测集就没有迭代方向',
        body: '产品化 LLM 应用的迭代速度取决于评测闭环的质量，而不是模型选择。应先用真实失败样本构建小而准的评测集，再谈提示词优化与模型替换。',
        cites: ['hamel.dev · Your AI product needs evals', 'eugeneyan.com · 线下 eval 与线上表现'] },
      { section: '案例与证据', title: 'Cubox 与 Karakeep 的收藏—整理链路差异',
        body: '两者都完成了「保存并找回」：Cubox 覆盖跨端收藏、正文解析、快照与 AI 全库问答；Karakeep 以自托管方式覆盖多类型采集、LLM 自动标签与语义搜索。二者的共同止步处是「单篇内容理解」——都不做类别级知识的持续增量综合。',
        cites: ['help.cubox.pro · 功能帮助中心'] },
    ],
    versions: [
      { v: 5, summary: '新增 Cubox 与 Karakeep 链路差异案例', counts: { ADD: 1 }, at: '3 天前' },
      { v: 4, summary: '补充提示词按代码管理的实践条目', counts: { ENRICH: 2 }, at: '5 天前' },
      { v: 3, summary: '采纳「上下文中部利用率下降」为核心结论', counts: { ADD: 2, ENRICH: 1 }, at: '6 天前' },
      { v: 2, summary: '补入 Eval 驱动迭代的前置条件', counts: { ENRICH: 1 }, at: '8 天前' },
      { v: 1, summary: '类别建立，首批知识入库', counts: { ADD: 4 }, at: '10 天前' },
    ],
  },
  'kb-infra': {
    version: 6, itemCount: 21, sourceCount: 8,
    overview: '围绕 LLM 推理阶段的显存、批处理与调度展开。主线是「解码阶段受显存带宽约束」这一基本事实，由此派生出 KV Cache 管理、连续批处理与前缀复用三类优化手段。',
    blocks: [
      { section: '核心知识', title: '解码阶段受显存带宽而非算力约束',
        body: '解码是逐 token 的自回归过程，每步都要读取全部权重与 KV Cache，因此瓶颈在显存带宽而非算力。这决定了提升吞吐的主要手段是提高显存效率与批大小，而非单纯堆算力。',
        cites: ['kipp.ly · Transformer Inference Arithmetic'] },
    ],
    versions: [
      { v: 6, summary: '补充 TensorRT-LLM 的 in-flight batching 机制', counts: { ENRICH: 1 }, at: '昨天' },
      { v: 5, summary: '新增连续批处理的调度开销分析', counts: { ADD: 2 }, at: '4 天前' },
      { v: 4, summary: '采纳「解码受带宽约束」为核心结论', counts: { ADD: 3 }, at: '7 天前' },
      { v: 3, summary: '补充显存估算方法', counts: { ENRICH: 2 }, at: '9 天前' },
      { v: 2, summary: '新增 KV Cache 基础概念', counts: { ADD: 2 }, at: '11 天前' },
      { v: 1, summary: '类别建立', counts: { ADD: 3 }, at: '14 天前' },
    ],
  },
  'kb-eval': {
    version: 4, itemCount: 16, sourceCount: 5,
    overview: '关注模型评测的方法与陷阱。核心张力在于「可扩展的自动评测」与「可信的细粒度区分」之间的取舍——这一张力目前以一条未裁定分歧的形式记录在本类别中。',
    blocks: [
      { section: '方法与实践', title: '线下 eval 与线上表现常不一致',
        body: '评测集与线上分布脱节是最常见原因。应定期用线上真实失败样本回补评测集，而不是只在初期构建一次。',
        cites: ['eugeneyan.com · 为什么线下 eval 分数和线上表现总是不一致'] },
    ],
    versions: [
      { v: 4, summary: '采纳 LLM-as-a-Judge 一致率结论', counts: { ADD: 1 }, at: '5 天前' },
      { v: 3, summary: '补充线下线上不一致的归因', counts: { ENRICH: 2 }, at: '8 天前' },
      { v: 2, summary: '新增 HELM 评测框架条目', counts: { ADD: 2 }, at: '10 天前' },
      { v: 1, summary: '类别建立', counts: { ADD: 3 }, at: '13 天前' },
    ],
  },
  'kb-career': {
    version: 3, itemCount: 12, sourceCount: 4,
    overview: '面向 2027 届秋招的岗位画像与流程信息。相比技术类别，此处结论时效性强，需定期更新。',
    blocks: [
      { section: '核心知识', title: 'AI 岗与传统研发岗的筛选差异',
        body: 'AI 相关岗位普遍增加一轮技术方案讨论，考察对模型能力边界、数据链路与评测方案的理解，而非只看编码能力。',
        cites: ['nowcoder.com · AI 产品经理面试高频题'] },
    ],
    versions: [
      { v: 3, summary: '补充集成电路背景转型路径', counts: { ENRICH: 1 }, at: '3 天前' },
      { v: 2, summary: '新增字节 Seed / AI Infra 岗位说明', counts: { ADD: 2 }, at: '6 天前' },
      { v: 1, summary: '类别建立', counts: { ADD: 3 }, at: '9 天前' },
    ],
  },
};


/* ==========================================================================
   §5 Mock API
   --------------------------------------------------------------------------
   ★ 这一节的函数签名就是未来真实后端的接口形状。★
   真实现时替换函数体即可，不需改动调用方与数据结构。
   ========================================================================== */

const mockApi = {
  /**
   * 规范化 URL 并做安全校验。
   * [真实现] 需做 DNS/IP 二次校验，阻止 SSRF、重定向到内网与本地协议（PRD 10.4）。
   */
  normalizeUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return { ok: false, reason: '请输入链接' };
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch { return { ok: false, reason: '不是合法的链接格式' }; }
    // 阻断内网与本地地址
    const host = u.hostname;
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[?::1)/i.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      return { ok: false, reason: '出于安全策略，不抓取内网与本地地址' };
    }
    // 清理常见追踪参数
    ['utm_source','utm_medium','utm_campaign','utm_term','utm_content','fbclid','gclid','spm'].forEach(k => u.searchParams.delete(k));
    return { ok: true, url: u.toString().replace(/\/$/, ''), site: host.replace(/^www\./, '') };
  },

  /**
   * 抓取并解析网页。
   * [真实现] HTTP 抓取 + Readability 类正文抽取，失败时降级到无头浏览器（PRD 7.2）。
   *          返回 { title, site, publishedAt, html, plainText, contentHash, parseStatus }。
   * demo：命中预置库返回真实内容；否则按域名与路径关键词生成合理结果并标 isDemoData。
   */
  fetchAndParse(url, site) {
    const seed = SEED_LINKS.find(s => url.replace(/\/$/, '') === s.url.replace(/\/$/, ''));
    if (seed) return { ...JSON.parse(JSON.stringify(seed)), isDemoData: false };
    return { ...this._degrade(url, site), isDemoData: true };
  },

  /**
   * AI 分析：摘要 + 分类 + 三类标签。
   * [真实现] 拆成三个独立可重试的任务：summarize_content / recommend_category / generate_typed_tags。
   *          必须结构化输出，每条结论携带 evidence_quote 或 source_chunk_id（PRD 8.2）。
   * demo：预置库直接返回已写好的结果；降级数据用关键词规则推断。
   */
  aiAnalyze(parsed) {
    return {
      summaryShort: parsed.summaryShort,
      points: parsed.points || [],
      categoryId: parsed.categoryId,
      categoryConf: parsed.categoryConf,
      categoryCandidates: parsed.categoryCandidates || null,
      tags: parsed.tags,
    };
  },

  /**
   * 知识库增量更新计划：判定 ADD / ENRICH / CONFLICT / DUPLICATE / IGNORE。
   * [真实现] 对应 PRD 8.1 的 plan_knowledge_update。
   *          只检索相关知识块做增量判定，不重写整个知识库（避免成本与内容漂移）。
   * demo：预置库带 impacts；降级数据按类别匹配度生成 1-2 条 ADD/ENRICH。
   */
  planKnowledgeUpdate(parsed) {
    return parsed.impacts || [];
  },

  /** 降级生成：任意链接的合理结果。明确标记为演示数据，不假装真抓了网页。 */
  _degrade(url, site) {
    const KEYWORD_MAP = [
      { re: /(vllm|sglang|kv.?cache|cuda|gpu|infer|serving|tensorrt|显存|推理|吞吐|量化)/i,
        kb: 'kb-infra', topic: '推理优化', form: '工具', use: '方案评审' },
      { re: /(eval|benchmark|judge|评测|基准|指标|标注)/i,
        kb: 'kb-eval', topic: '评测方法', form: '方法论', use: '评测体系设计' },
      { re: /(agent|prompt|rag|llm|product|设计|需求|产品)/i,
        kb: 'kb-product', topic: 'Agent 编排', form: '观点', use: '产品设计' },
      { re: /(job|career|recruit|招聘|校招|简历|面试|实习)/i,
        kb: 'kb-career', topic: '岗位画像', form: '数据', use: '投递决策' },
    ];
    const hay = url + ' ' + site;
    const hit = KEYWORD_MAP.find(m => m.re.test(hay));
    const kbId = hit ? hit.kb : 'kb-product';
    const kbName = (SEED_CATEGORIES.find(c => c.id === kbId) || {}).name || '';
    // 从路径末段构造一个可读标题
    let slug = '';
    try {
      const segs = new URL(url).pathname.split('/').filter(Boolean);
      slug = decodeURIComponent(segs[segs.length - 1] || '').replace(/[-_]+/g, ' ').replace(/\.\w+$/, '').trim();
    } catch { /* noop */ }
    const title = slug ? `${site} · ${slug.slice(0, 48)}` : `来自 ${site} 的收藏`;

    return {
      url, site, title,
      summaryShort: `演示数据：本条为降级生成，未真实抓取 ${site} 的正文。`,
      points: [
        `本条链接不在预置库中，因此标题与摘要由域名与路径关键词推断而来。::演示`,
        `真实产品会抓取正文并由模型生成带原文依据的要点。::演示`,
      ],
      categoryId: kbId, categoryConf: 0.66,
      categoryCandidates: null,
      tags: {
        topic: [hit ? hit.topic : '未分类'],
        form:  [hit ? hit.form : '观点'],
        use:   [hit ? hit.use : '待定'],
      },
      impacts: [
        { type: IMPACT.ADD, kbId, section: '核心知识',
          blockTitle: `来自 ${site} 的新增条目（演示）`,
          body: `这是一条降级生成的演示知识块，用于展示「新卡片入库后知识库真的会变化」这一链路。真实产品中此处应为模型从正文提炼的知识点，并附原文依据片段。归入「${kbName}」是按域名与路径关键词推断的结果。`,
          cite: `${site} · 演示数据` },
      ],
      _degraded: true,
    };
  },
};


/* ==========================================================================
   §6 Store：唯一状态容器
   --------------------------------------------------------------------------
   极简订阅模型（无框架依赖）。真实现可换 Redux/Zustand/Pinia，
   但 state 形状与 action 语义应保持一致。
   ========================================================================== */

function createStore() {
  const listeners = new Set();

  const state = {
    cards: [],                 // SourceCard[]，最近保存在前
    categories: [],            // {id,name}[]
    kbs: {},                   // { [kbId]: KnowledgeBase }
    disputes: {},              // { [disputeId]: Dispute }
    changeFeed: [],            // L2 变更流 [{id,type,text,kbId,body,quote,cite,open}]
    silentLog: [],             // L0 静默日志 [{type,reason,at}]
    l1: null,                  // 当前 L1 连线 {cardId,kbId,type} —— 一次性，播完置 null
    view: 'workbench',         // 当前视图
    viewParam: null,           // 视图参数（如知识库 id、卡片 id）
    todayCount: 0,
  };

  /* ---- 初始化 ---------------------------------------------------------- */
  state.categories = SEED_CATEGORIES.map(c => ({ ...c }));
  SEED_CATEGORIES.forEach(c => {
    const seed = SEED_KB_CONTENT[c.id];
    state.kbs[c.id] = {
      id: c.id, name: c.name,
      version: seed.version, itemCount: seed.itemCount, sourceCount: seed.sourceCount,
      overview: seed.overview,
      blocks: seed.blocks.map((b, i) => ({ id: `${c.id}-b${i}`, ...b, changeType: null })),
      disputes: [], versions: seed.versions.map(v => ({ ...v })), unread: 0,
      updatedAt: seed.versions[0].at,
    };
  });
  // 预置两条已存在的分歧（模拟历史遗留的待裁定项）
  Object.values(SEED_DISPUTES).forEach(d => {
    state.disputes[d.id] = JSON.parse(JSON.stringify(d));
  });

  /* ---- 订阅 ------------------------------------------------------------ */
  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  function emit() { listeners.forEach(fn => fn(state)); }

  /* ---- Actions --------------------------------------------------------- */

  /**
   * 提交链接。立即返回处理中卡片（PRD 7.1：1 秒内反馈），后续阶段异步推进。
   */
  function submitLink(raw) {
    const norm = mockApi.normalizeUrl(raw);
    if (!norm.ok) return { ok: false, reason: norm.reason };

    // 去重（PRD 7.1）：同 URL 已存在则只刷新保存时间
    const dup = state.cards.find(c => c.url === norm.url);
    if (dup) {
      dup.createdAt = Date.now();
      state.cards = [dup, ...state.cards.filter(c => c.id !== dup.id)];
      emit();
      return { ok: true, duplicated: true, cardId: dup.id };
    }

    const parsed = mockApi.fetchAndParse(norm.url, norm.site);
    const card = {
      id: 'card-' + Math.random().toString(36).slice(2, 9),
      url: norm.url, site: parsed.site || norm.site,
      title: parsed.title,
      summaryShort: '', points: [], tags: { topic: [], form: [], use: [] },
      categoryId: null, categoryConf: 0, categoryCandidates: null,
      stage: STAGES.PARSING,
      stepStatus: { meta: STEP.OK, parse: STEP.RUNNING, snapshot: STEP.PENDING, ai: STEP.PENDING, knowledge: STEP.PENDING },
      stageNote: '正在抓取正文', stageIndex: 0,
      failReason: null, impacts: [],
      isDemoData: !!parsed.isDemoData,
      createdAt: Date.now(),
      _parsed: parsed,     // 内部：分阶段揭示用
    };
    state.cards = [card, ...state.cards];
    state.todayCount += 1;
    emit();
    _runPipeline(card);
    return { ok: true, cardId: card.id };
  }

  /**
   * 分阶段推进处理流水线。
   * [真实现] 由后台任务队列驱动，各步骤独立可重试；此处用定时器模拟。
   */
  function _runPipeline(card) {
    const parsed = card._parsed;
    let i = 0;

    function next() {
      const cur = state.cards.find(c => c.id === card.id);
      if (!cur) return;   // 卡片已被移除

      // 解析失败分支：在 parse 步骤后中断
      if (i === 1 && parsed.failCode) {
        const f = FAIL_CODES[parsed.failCode];
        cur.stage = STAGES.FAILED;
        cur.failReason = f.code;
        cur.stepStatus.parse = STEP.FAIL;
        cur.stepStatus.snapshot = parsed.failCode === 'TOO_SHORT' ? STEP.OK : STEP.OK;
        cur.stepStatus.ai = STEP.SKIPPED;
        cur.stepStatus.knowledge = STEP.SKIPPED;
        cur.stageNote = f.label;
        emit();
        return;
      }

      if (i >= STAGE_FLOW.length) {
        // AI 完成，揭示分析结果
        const ai = mockApi.aiAnalyze(parsed);
        Object.assign(cur, {
          summaryShort: ai.summaryShort, points: ai.points,
          tags: ai.tags, categoryId: ai.categoryId,
          categoryConf: ai.categoryConf, categoryCandidates: ai.categoryCandidates,
        });
        cur.stepStatus.ai = STEP.OK;

        // 置信度路由（PRD 7.5）
        if (ai.categoryConf < CONF_THRESHOLD.NEED_REVIEW ||
            (ai.categoryCandidates && ai.categoryConf < CONF_THRESHOLD.AUTO_ACCEPT)) {
          cur.stage = STAGES.UNCLASSIFIED;
          cur.stageNote = '待分类确认';
          cur.stepStatus.knowledge = STEP.PENDING;
          emit();
          return;   // 等用户确认后再入库
        }
        _commitKnowledge(cur);
        return;
      }

      const st = STAGE_FLOW[i];
      cur.stage = st.stage;
      cur.stageNote = st.note;
      cur.stageIndex = i + 1;
      STAGE_FLOW.slice(0, i).forEach(s => { cur.stepStatus[s.step] = STEP.OK; });
      cur.stepStatus[st.step] = STEP.RUNNING;
      emit();
      i += 1;
      setTimeout(next, st.ms);
    }
    setTimeout(next, 60);
  }

  /**
   * 确认低置信度卡片的类别，然后入库。
   * 注意：改类别后三类标签必须基于新类别重新生成（PRD 5.3）。
   */
  function confirmCategory(cardId, categoryId) {
    const card = state.cards.find(c => c.id === cardId);
    if (!card) return;
    const changed = card.categoryId !== categoryId;
    card.categoryId = categoryId;
    card.categoryConf = 1;          // 人工确认 = 确定
    card.categoryCandidates = null;
    if (changed) {
      // 类别变了 → 标签重新生成。demo 简化为按新类别取默认标签集。
      card.tags = _regenTags(categoryId, card.tags);
      // 影响目标也要跟着改
      card._parsed.impacts = (card._parsed.impacts || []).map(im => ({ ...im, kbId: categoryId }));
    }
    _commitKnowledge(card);
  }

  function _regenTags(kbId, old) {
    const DEFAULTS = {
      'kb-infra':   { topic: ['推理优化'], form: ['工具'],   use: ['方案评审'] },
      'kb-eval':    { topic: ['评测方法'], form: ['方法论'], use: ['评测体系设计'] },
      'kb-product': { topic: ['Agent 编排'], form: ['观点'], use: ['产品设计'] },
      'kb-career':  { topic: ['岗位画像'], form: ['数据'],   use: ['投递决策'] },
    };
    return DEFAULTS[kbId] || old;
  }

  /**
   * 把卡片的知识影响写入知识库。这是 Klipp 的核心动作。
   * 触发：L1 连线（仅 ADD）、L2 变更流（ADD/ENRICH/CONFLICT）、L0 日志（DUPLICATE/IGNORE）。
   */
  function _commitKnowledge(card) {
    const impacts = mockApi.planKnowledgeUpdate(card._parsed);
    card.impacts = impacts.map(im => ({ type: im.type, kbId: im.kbId, blockTitle: im.blockTitle || im.targetBlock || '' }));
    card.stage = STAGES.DONE;
    card.stageNote = '全部完成';
    card.stepStatus.knowledge = STEP.OK;

    const feedAdds = [];
    let primaryKb = null, hasAdd = false;

    impacts.forEach(im => {
      const kb = state.kbs[im.kbId];
      if (!kb) return;
      primaryKb = primaryKb || kb;

      if (im.type === IMPACT.ADD) {
        kb.blocks.push({
          id: 'blk-' + Math.random().toString(36).slice(2, 8),
          section: im.section, title: im.blockTitle, body: im.body,
          cites: [im.cite], changeType: IMPACT.ADD,
        });
        kb.itemCount += 1;
        hasAdd = true;
        feedAdds.push({
          id: 'f-' + Math.random().toString(36).slice(2, 8),
          type: IMPACT.ADD, kbId: kb.id, kbName: kb.name, kbVersion: kb.version + 1,
          text: `新增「${im.blockTitle}」`,
          body: `写入到「${im.section}」区。` + im.body,
          cite: im.cite, open: false,
        });
      }

      if (im.type === IMPACT.ENRICH) {
        const target = kb.blocks.find(b => b.title === im.targetBlock);
        if (target) {
          target.enrichNote = im.body;
          target.cites = [...new Set([...target.cites, im.cite])];
          target.changeType = IMPACT.ENRICH;
        }
        feedAdds.push({
          id: 'f-' + Math.random().toString(36).slice(2, 8),
          type: IMPACT.ENRICH, kbId: kb.id, kbName: kb.name, kbVersion: kb.version + 1,
          text: `补充「${im.targetBlock}」的适用条件`,
          body: im.body, cite: im.cite, open: false,
        });
      }

      if (im.type === IMPACT.CONFLICT) {
        const d = state.disputes[im.disputeId];
        if (d) {
          d.status = 'open';
          d.triggeredByCard = card.id;
          if (!kb.disputes.includes(d.id)) kb.disputes.push(d.id);
          kb.unread += 1;
          feedAdds.push({
            id: 'f-' + Math.random().toString(36).slice(2, 8),
            type: IMPACT.CONFLICT, kbId: kb.id, kbName: kb.name, kbVersion: kb.version,
            text: `与既有结论冲突：${d.topic}`,
            body: d.why, cite: d.new.source, disputeId: d.id,
            open: true,   // ★ CONFLICT 是唯一默认展开项
          });
        }
      }

      if (im.type === IMPACT.DUPLICATE || im.type === IMPACT.IGNORE) {
        // L0 静默：不进变更流，只进日志。但必须附理由（静默≠不可审计）
        state.silentLog.unshift({ type: im.type, reason: im.reason, at: '刚刚' });
      }
    });

    if (primaryKb && feedAdds.some(f => f.type !== IMPACT.CONFLICT)) {
      primaryKb.version += 1;
      primaryKb.sourceCount += 1;
      primaryKb.updatedAt = '刚刚';
      const counts = {};
      feedAdds.forEach(f => { if (f.type !== IMPACT.CONFLICT) counts[f.type] = (counts[f.type] || 0) + 1; });
      primaryKb.versions.unshift({
        v: primaryKb.version,
        summary: feedAdds.filter(f => f.type !== IMPACT.CONFLICT).map(f => f.text).join('；'),
        counts, at: '刚刚',
      });
    }

    state.changeFeed = [...feedAdds, ...state.changeFeed].slice(0, 12);

    // L1 连线：仅 ADD 触发，一次性
    if (hasAdd && primaryKb) {
      state.l1 = { cardId: card.id, kbId: primaryKb.id, type: IMPACT.ADD, at: Date.now() };
    }
    emit();
  }

  /**
   * 裁定冲突。三个出口各自产生不同后果 —— 这是产品观的核心体现。
   */
  function resolveDispute(disputeId, resolution) {
    const d = state.disputes[disputeId];
    if (!d) return;
    const kb = state.kbs[d.kbId];

    if (resolution === RESOLUTION.DEFER) {
      // 暂不决定：分歧保留，未读不清除
      return { deferred: true };
    }

    const outcome = d.outcomes[resolution];
    if (!outcome) return;

    if (outcome.newBlock) {
      kb.blocks.push({
        id: 'blk-' + Math.random().toString(36).slice(2, 8),
        section: outcome.newBlock.section, title: outcome.newBlock.title,
        body: outcome.newBlock.body, cites: [outcome.newBlock.cite],
        changeType: IMPACT.ADD, fromResolution: resolution,
      });
      kb.itemCount += 1;
    }
    if (outcome.archiveBlock) {
      const b = kb.blocks.find(x => x.title === outcome.archiveBlock);
      if (b) { b.archived = true; b.changeType = 'ARCHIVED'; }
    }

    d.status = 'resolved';
    d.resolution = resolution;
    d.resolvedAt = '刚刚';
    kb.unread = Math.max(0, kb.unread - 1);
    kb.version += 1;
    kb.updatedAt = '刚刚';
    kb.versions.unshift({
      v: kb.version, summary: outcome.versionSummary,
      counts: outcome.newBlock ? { ADD: 1 } : {}, at: '刚刚', fromResolution: resolution,
    });

    // 变更流中该冲突条目转为已裁定
    state.changeFeed = state.changeFeed.map(f =>
      f.disputeId === disputeId ? { ...f, resolved: true, resolutionLabel: outcome.label, open: false } : f);

    emit();
    return { ok: true, outcome };
  }

  /** 重试失败步骤。[真实现] 重新入队对应 Job。 */
  function retryStep(cardId, stepKey) {
    const card = state.cards.find(c => c.id === cardId);
    if (!card) return;
    card.stepStatus[stepKey] = STEP.RUNNING;
    card.stageNote = '重试中';
    emit();
    setTimeout(() => {
      // demo：重试仍然失败（登录墙不会因重试而消失），如实呈现
      card.stepStatus[stepKey] = STEP.FAIL;
      card.stageNote = FAIL_CODES[Object.keys(FAIL_CODES).find(k => FAIL_CODES[k].code === card.failReason)]?.label || '失败';
      emit();
    }, 900);
  }

  /** 手工粘贴正文兜底（PRD 7.2 允许的降级路径）。 */
  function submitManualText(cardId, text) {
    const card = state.cards.find(c => c.id === cardId);
    if (!card) return { ok: false, reason: '卡片不存在' };
    if (!text || text.trim().length < 200) return { ok: false, reason: '正文需不少于 200 字，否则会被标记为「解析不完整」' };
    card.stepStatus.parse = STEP.OK;
    card.stepStatus.ai = STEP.RUNNING;
    card.failReason = null;
    card.stage = STAGES.AI;
    card.stageNote = '正在基于人工正文生成摘要';
    card.manualText = true;
    emit();
    setTimeout(() => {
      // 人工正文 → 走与正常路径一致的 AI 分析
      const kbId = card._parsed.categoryId || 'kb-career';
      const kbName = (state.categories.find(c => c.id === kbId) || {}).name || '';
      card.summaryShort = '基于人工提供正文生成的摘要（来源方式已单独记录）。';
      card.points = [`正文由用户手工粘贴，系统不改写内容，仅做清洗与结构化。::人工正文`];
      card.categoryId = kbId;
      card.categoryConf = 0.9;
      card.tags = _regenTags(kbId, card.tags);
      card._parsed.impacts = [{
        type: IMPACT.ADD, kbId, section: '核心知识',
        blockTitle: `${card.title}（人工正文）`,
        body: `本条知识来自用户手工粘贴的正文，归入「${kbName}」。真实产品中此处为模型从人工正文提炼的知识点，来源方式标记为「人工提供」以便后续审计。`,
        cite: `${card.site} · 人工正文`,
      }];
      _commitKnowledge(card);
    }, 1100);
    return { ok: true };
  }

  function toggleFeed(id) {
    state.changeFeed = state.changeFeed.map(f => f.id === id ? { ...f, open: !f.open } : f);
    emit();
  }

  function undoFeed(id) {
    const f = state.changeFeed.find(x => x.id === id);
    if (!f) return;
    const kb = state.kbs[f.kbId];
    if (kb && f.type === IMPACT.ADD) {
      const idx = kb.blocks.findIndex(b => b.title === f.text.replace(/^新增「|」$/g, ''));
      if (idx >= 0) { kb.blocks.splice(idx, 1); kb.itemCount = Math.max(0, kb.itemCount - 1); }
    }
    state.changeFeed = state.changeFeed.filter(x => x.id !== id);
    emit();
  }

  function clearL1() { state.l1 = null; emit(); }

  function go(view, param) { state.view = view; state.viewParam = param || null; emit(); }

  function restoreVersion(kbId, v) {
    const kb = state.kbs[kbId];
    if (!kb) return;
    kb.version += 1;
    kb.versions.unshift({ v: kb.version, summary: `恢复到 v${v}`, counts: {}, at: '刚刚', isRestore: true, restoredFrom: v });
    kb.updatedAt = '刚刚';
    emit();
  }

  return {
    state, subscribe,
    submitLink, confirmCategory, resolveDispute, retryStep, submitManualText,
    toggleFeed, undoFeed, clearL1, go, restoreVersion,
    // 常量导出，供 UI 层引用（UI 不应自行定义这些语义）
    STAGES, STEP, STEP_KEYS, FAIL_CODES, IMPACT, IMPACT_VISIBILITY, RESOLUTION, CONF_THRESHOLD,
    SEED_LINKS,
  };
}

/* 浏览器全局导出（demo 用 <script> 直接引入，无构建步骤） */
if (typeof window !== 'undefined') {
  window.KlippStore = { createStore, STAGES, STEP, IMPACT, RESOLUTION, SEED_LINKS, mockApi };
}
