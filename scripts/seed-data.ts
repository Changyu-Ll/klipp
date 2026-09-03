/**
 * 种子数据定义
 * ---------------------------------------------------------------------------
 * 三条硬约束，改这个文件前必须先读：
 *
 * 1. ★ 7 条知识块的 title / body / sourceLabel 必须与 eval/run-eval.mjs 的
 *    BASELINE_KB 逐字一致 ★
 *    run-eval.mjs 把 blocks 的 title、body、cites 拼进 User Prompt 喂给模型。
 *    产品这边若用了更详细的版本，模型看到的知识就和评测时不同，
 *    评测出来的准确率反映不了线上行为。
 *    这也是为什么「Cubox 与 Karakeep」用的是 BASELINE_KB 的简版而非
 *    klipp-store.js SEED_KB_CONTENT 的详版 —— 详版没进评测，用它就制造了偏差。
 *
 * 2. overview（类别概览）不受此约束。
 *    run-eval.mjs 不把 overview 喂给模型，所以这里用 SEED_KB_CONTENT 的原文。
 *
 * 3. 版本历史不伪造。
 *    SEED_KB_CONTENT 里有 v1–v6 的历史条目，但那些版本各自包含哪些知识块无从得知。
 *    本 schema 的版本是「块的完整快照」，伪造历史就等于编造每个版本的知识内容。
 *    所以种子只建 v1，版本历史由真实操作产生。
 */

import type { BlockSection } from '@/lib/constants';

/* ==========================================================================
   类别
   ========================================================================== */

export interface SeedCategory {
  id: string;
  name: string;
  sortOrder: number;
  overview: string;
}

export const SEED_CATEGORIES: SeedCategory[] = [
  {
    id: 'kb-infra',
    name: 'LLM 推理与服务化',
    sortOrder: 1,
    overview:
      '围绕 LLM 推理阶段的显存、批处理与调度展开。主线是「解码阶段受显存带宽约束」这一基本事实，由此派生出 KV Cache 管理、连续批处理与前缀复用三类优化手段。',
  },
  {
    id: 'kb-eval',
    name: '模型评测方法论',
    sortOrder: 2,
    overview:
      '关注模型评测的方法与陷阱。核心张力在于「可扩展的自动评测」与「可信的细粒度区分」之间的取舍——这一张力目前以一条未裁定分歧的形式记录在本类别中。',
  },
  {
    id: 'kb-product',
    name: 'AI 产品设计与 Agent 落地',
    sortOrder: 3,
    overview:
      '这一类别汇集了把 LLM 能力落地为可交付产品的判断依据，主线有三条：编排形态的选择（固定 workflow 与自主 agent 的边界）、评测先行的迭代方式（没有 eval 就没有迭代方向）、以及上下文供给策略（检索、长上下文与缓存之间的成本权衡）。来源以一线实践复盘为主，因此结论偏工程取舍，适用条件比普适定律更重要。',
  },
  {
    id: 'kb-career',
    name: '2027 秋招 · AI 产品 / Infra',
    sortOrder: 4,
    overview: '面向 2027 届秋招的岗位画像与流程信息。相比技术类别，此处结论时效性强，需定期更新。',
  },
];

/* ==========================================================================
   可抓取来源
   --------------------------------------------------------------------------
   这 4 个 URL 会在 seed 时真实抓取，落 ParsedContent + content_chunks，
   知识块的引用据此绑定到真实段落编号。抓不到就降级为 source_only 并如实标注。
   ========================================================================== */

export interface SeedSource {
  key: string;
  url: string;
  site: string;
  /** 兜底标题。抓取成功后用真实解析出的标题覆盖。 */
  fallbackTitle: string;
  categoryId: string;
  /** true 表示这条本身就是用来演示失败路径的，不期待抓取成功 */
  expectFailure?: boolean;
  /**
   * 低置信度分类。
   *
   * ★ 为什么必须有这么一条种子 ★
   * 「置信度不足时交回人判断」是这个产品的核心主张之一，
   * 而设计稿 04 那一屏只在有待确认卡片时才可达。
   * 没有这条种子，那一屏就永远是死代码 —— 演示时看不到，
   * 回归时也测不到。
   *
   * 选的文章本身在分类上确实有歧义（模型发布论文同时涉及
   * 训练基础设施、数据构建与评测结果），不是为了凑一个低分。
   */
  lowConfidence?: {
    candidates: Array<{ id: string; conf: number; why: string }>;
  };
}

export const SEED_SOURCES: SeedSource[] = [
  {
    key: 'kipply-inference-arithmetic',
    url: 'https://kipp.ly/transformer-inference-arithmetic/',
    site: 'kipp.ly',
    fallbackTitle: 'Transformer Inference Arithmetic',
    categoryId: 'kb-infra',
  },
  {
    key: 'lost-in-the-middle',
    url: 'https://arxiv.org/abs/2307.03172',
    site: 'arxiv.org',
    fallbackTitle: 'Lost in the Middle: How Language Models Use Long Contexts',
    categoryId: 'kb-product',
  },
  {
    key: 'judging-llm-as-a-judge',
    url: 'https://arxiv.org/abs/2306.05685',
    site: 'arxiv.org',
    fallbackTitle: 'Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena',
    categoryId: 'kb-eval',
  },
  {
    key: 'hamel-evals',
    url: 'https://hamel.dev/blog/posts/evals/',
    site: 'hamel.dev',
    fallbackTitle: 'Your AI Product Needs Evals',
    categoryId: 'kb-product',
  },
  {
    key: 'falcon-series',
    url: 'https://arxiv.org/abs/2311.16867',
    site: 'arxiv.org',
    fallbackTitle: 'The Falcon Series of Open Language Models',
    // 待确认，所以不预设归属；这个值只在用户放弃确认时作为回退占位
    categoryId: 'kb-infra',
    lowConfidence: {
      candidates: [
        {
          id: 'kb-infra',
          conf: 0.62,
          why: '论文大篇幅讨论分布式训练拓扑、数据管线吞吐与显存分配策略，与该类别既有的推理成本与显存优化条目在方法层面同源。但它讲的是训练侧而非推理侧，落点并不完全一致。',
        },
        {
          id: 'kb-eval',
          conf: 0.48,
          why: '文中给出了跨多个基准的评测结果与对比方法，与该类别的评测方法论条目有交集。但评测在文中是用来支撑模型效果的证据，而不是讨论评测方法本身。',
        },
        {
          id: 'kb-product',
          conf: 0.29,
          why: '仅因涉及开源模型选型这一点与该类别的模型替换讨论有关联，全文没有产品设计或落地取舍的论述，归入此类会稀释该类别的知识密度。',
        },
      ],
    },
  },
];

/* ==========================================================================
   失败路径演示来源
   --------------------------------------------------------------------------
   klipp-store.js 里这两条用的是虚构域名（research.example-sec.com 与
   一个不存在的知乎 slug），真抓只会得到 DNS 失败和 404，
   演示不到 PARSE_LOGIN_REQUIRED 与 PARSE_TOO_SHORT 这两个有产品含义的失败态。
   这里换成真实站点，seed 时真抓一次并把真实失败结果落库；之后不再联网。

   ★ 这两个 URL 是候选，seed 会把实际得到的失败码打印出来。
     若实际失败码与期望不符，需要换 URL —— 不接受为了好看而伪造失败码。
   ========================================================================== */

export interface SeedFailureSource extends SeedSource {
  /** 期望命中的失败码键，仅用于 seed 输出对照，不影响实际落库的值 */
  expectedFailKey: string;
  /** 为什么选这个 URL */
  rationale: string;
}

export const SEED_FAILURE_SOURCES: SeedFailureSource[] = [
  {
    key: 'login-wall',
    url: 'https://www.wsj.com/tech/ai',
    site: 'wsj.com',
    fallbackTitle: 'WSJ · AI 板块（付费墙）',
    categoryId: 'kb-product',
    expectFailure: true,
    expectedFailKey: 'LOGIN_REQUIRED',
    rationale:
      '实测返回 HTTP 401 Unauthorized。401 的 HTTP 语义就是「需要认证」，映射到 PARSE_LOGIN_REQUIRED 是标准做法而非为了好看而伪造。用于演示合规边界：系统检测到付费墙后如实报告，不尝试绕过。',
  },
  {
    key: 'spa-no-content',
    url: 'https://excalidraw.com/',
    site: 'excalidraw.com',
    fallbackTitle: 'Excalidraw（纯前端渲染）',
    categoryId: 'kb-product',
    expectFailure: true,
    expectedFailKey: 'READABILITY_FAILED',
    rationale:
      '实测 HTTP 200 但 HTML 仅 6856 字符且无文章主体，Readability 直接抽取失败。这是纯前端渲染页的真实结果，用于演示「手工粘贴正文」兜底路径。',
  },
];

/* ==========================================================================
   知识块
   --------------------------------------------------------------------------
   ★ title / body / sourceLabel 与 BASELINE_KB 逐字一致，不要改 ★
   ========================================================================== */

export interface SeedBlock {
  blockKey: string;
  kbId: string;
  section: BlockSection;
  /** 与 BASELINE_KB 的 blocks[].title 一致 */
  title: string;
  /** 与 BASELINE_KB 的 blocks[].body 一致 */
  body: string;
  /** 与 BASELINE_KB 的 blocks[].cites 一致 —— 它会被拼进 Prompt */
  sourceLabel: string;
  /**
   * 对应的可抓取来源 key。null 表示该来源在全项目内没有 URL，
   * 引用只能是 source_only —— 不为它编造段落号。
   */
  sourceKey: string | null;
  /**
   * 优先尝试用这句原文定位段落。必须是来源页面里真实存在的连续文本。
   *
   * 定位不到时**不会**退回关键词打分 —— 知识块引用走 bindPointEvidence
   * 的严格匹配，失败就如实降级成 source_only。
   * 早期版本用关键词兜底，结果把「解码受显存带宽约束」绑到了文章目录段，
   * 只因为那段里出现过 "bandwidth" 一词。宁可少标，不可错标。
   */
  preferredQuote?: string;
  /** 保留给未来的模糊定位；当前知识块引用不使用它 */
  anchorKeywords: string[];
  orderIndex: number;
}

/**
 * 知识库的第二个版本（真实演进）
 * ---------------------------------------------------------------------------
 * 为什么需要这个：版本 diff 屏（design/klipp-07）支持 5 类变更
 * —— added / enriched / revised / removed / archived。
 * 但种子原来只写 v1，于是每个库都「没有上一版可对比」，
 * 除 added 之外的 4 条渲染路径**从未被任何页面或测试走到过**。
 * 那等于四分之三的 diff 能力是死代码。
 *
 * 选 kb-infra 而不是 kb-product：裁定测试的 resetToSeed() 会删掉
 * kb-product 里 v1 以上的所有版本，种子造的 v2 会被测试抹掉。
 *
 * 三条变更都必须是真实的知识演进，不是为了填满 diff 而编的：
 *   ENRICH  给既有结论补上「为什么」的量化依据（真实 ¶16）
 *   ADD     补一条 v1 漏掉的、同一来源支持的新结论（真实 ¶12）
 *   ARCHIVE 归档一条被上面两条取代的粗糙表述
 */
export interface SeedV2Change {
  kind: 'enrich' | 'add' | 'archive';
  blockKey: string;
  section?: BlockSection;
  title?: string;
  body?: string;
  /** ENRICH 的补充说明。diff 页会把它与原正文并列显示 */
  enrichNote?: string;
  sourceLabel?: string;
  sourceKey?: string;
  preferredQuote?: string;
  orderIndex?: number;
}

export const SEED_V2 = {
  kbId: 'kb-infra',
  changeSummary: '补充批大小与显存带宽的量化关系，新增小批场景的 KV Cache 取舍',
  changes: [
    {
      kind: 'enrich',
      blockKey: 'infra-decode-bandwidth',
      enrichNote:
        '补充量化依据：权重加载成本与批大小无关，因此单实例应尽可能提高批大小来摊薄这项固定开销 —— 这是「提升显存效率优于堆算力」的直接来源。',
      sourceLabel: 'kipp.ly · Transformer Inference Arithmetic',
      sourceKey: 'kipply-inference-arithmetic',
      preferredQuote:
        'We approximately want each instance to be able to do as large as a batch size as possible',
    },
    {
      kind: 'add',
      blockKey: 'infra-small-batch-kv',
      section: '核心知识',
      title: '小批量场景下 KV Cache 可能不划算',
      body: '批大小很小时瓶颈在显存带宽而非算力，此时读取 KV Cache 的带宽开销可能超过重算注意力的算力开销。这种场景下应放弃 KV Cache、直接付算力成本。',
      sourceLabel: 'kipp.ly · Transformer Inference Arithmetic',
      sourceKey: 'kipply-inference-arithmetic',
      preferredQuote:
        "we may be memory bandwidth bound rather than flops, in which case we won't even want to use the past cache",
      orderIndex: 2,
    },
  ] satisfies SeedV2Change[],
};

export const SEED_BLOCKS: SeedBlock[] = [
  /* ---- kb-infra（BASELINE_KB 1 条） ---- */
  {
    blockKey: 'infra-decode-bandwidth',
    kbId: 'kb-infra',
    section: '核心知识',
    title: '解码阶段受显存带宽而非算力约束',
    body: '解码是逐 token 的自回归过程，每步都要读取全部权重与 KV Cache，因此瓶颈在显存带宽而非算力。这决定了提升吞吐的主要手段是提高显存效率与批大小，而非单纯堆算力。',
    sourceLabel: 'kipp.ly · Transformer Inference Arithmetic',
    sourceKey: 'kipply-inference-arithmetic',
    /* ★ 必须给依据句，不能只靠关键词 ★
       之前这里只有 anchorKeywords，兜底命中了含 "bandwidth" 的目录段 ¶2
       （"Familiarity with this parameter counting post…"）——
       那一段根本不支持本条结论，但看起来像有出处。

       更糟的是它与卡片详情页的要点依据 ¶8 对不上：
       同一个论点在两处显示不同段落号，去核验的人会发现对不上。
       关键词只能找到话题邻近，不能验证段落是否支持论断。 */
    preferredQuote: 'memory bound would mean that no floperations are occurring',
    anchorKeywords: ['memory bound', 'floperations'],
    orderIndex: 1,
  },

  /* ---- kb-eval（BASELINE_KB 2 条） ---- */
  {
    blockKey: 'eval-offline-online-gap',
    kbId: 'kb-eval',
    section: '方法与实践',
    title: '线下 eval 与线上表现常不一致',
    body: '评测集与线上分布脱节是最常见原因。应定期用线上真实失败样本回补评测集，而不是只在初期构建一次。',
    // BASELINE_KB 里就是这个短形式，全项目没有对应 URL → 只能 source_only
    sourceLabel: 'eugeneyan.com',
    sourceKey: null,
    anchorKeywords: [],
    orderIndex: 1,
  },
  {
    blockKey: 'eval-judge-agreement',
    kbId: 'kb-eval',
    section: '核心知识',
    title: 'LLM-as-a-Judge 与人类偏好的一致率',
    body: '强模型作为评判者与人类偏好的一致率可达 80% 以上，与人类标注者之间的一致率相当。需注意该数据是在粗粒度成对偏好任务上测得的。',
    sourceLabel: 'arxiv.org · Judging LLM-as-a-Judge',
    sourceKey: 'judging-llm-as-a-judge',
    // ★ 这是论文 abstract 的真实原文（实测核对过）★
    // klipp-store.js 的 dispute-judge.old.quote 写的是 "We find that strong LLM judges…"，
    // 而论文原文是 "Our results reveal that…"。demo 那句是改写过的，不是连续原文。
    // 产品主张「引用必须是原文连续文本、不要改写」，所以这里用真实原文。
    preferredQuote:
      'Our results reveal that strong LLM judges like GPT-4 can match both controlled and crowdsourced human preferences well, achieving over 80% agreement',
    anchorKeywords: ['80% agreement', 'human preferences', 'LLM judges', 'GPT-4', 'MT-bench'],
    orderIndex: 2,
  },

  /* ---- kb-product（BASELINE_KB 3 条） ---- */
  {
    blockKey: 'product-eval-driven',
    kbId: 'kb-product',
    section: '核心知识',
    title: 'Eval 驱动迭代：没有评测集就没有迭代方向',
    body: '产品化 LLM 应用的迭代速度取决于评测闭环的质量，而不是模型选择。应先用真实失败样本构建小而准的评测集，再谈提示词优化与模型替换。',
    sourceLabel: 'hamel.dev · Your AI product needs evals',
    sourceKey: 'hamel-evals',
    /* 依据句取自真实抓取的 ¶44。
       原来只有 anchorKeywords，其中 'eval' 这种泛词会命中任何一段 ——
       改用严格匹配后如果写错，会诚实退化成 source_only 而不是给个错段落号。 */
    preferredQuote: 'When starting, you should examine as much data as possible',
    anchorKeywords: ['examine as much data', 'error analysis'],
    orderIndex: 1,
  },
  {
    blockKey: 'product-lost-in-middle',
    kbId: 'kb-product',
    section: '核心知识',
    title: '上下文中部信息利用率显著低于首尾',
    body: '在多文档问答任务中，把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。因此无论采用哪种上下文供给方案，都应避免把关键信息置于长上下文中部。',
    sourceLabel: 'arxiv.org · Lost in the Middle',
    sourceKey: 'lost-in-the-middle',
    // ★ 这是论文 abstract 的真实原文（实测核对过）★
    // klipp-store.js 的 dispute-rag.old.quote 写的是 "We find that performance is often highest…"，
    // 而论文原文是 "…we observe that performance is often highest…, even for explicitly long-context models."
    // demo 那句改了引导语也截掉了尾句，不是连续原文。这里用真实原文。
    preferredQuote:
      'we observe that performance is often highest when relevant information occurs at the beginning or end of the input context, and significantly degrades when models must access relevant information in the middle of long contexts',
    anchorKeywords: [
      'beginning or end',
      'middle of long contexts',
      'multi-document question answering',
      'long input contexts',
    ],
    orderIndex: 2,
  },
  {
    blockKey: 'product-cubox-karakeep',
    kbId: 'kb-product',
    section: '案例与证据',
    title: 'Cubox 与 Karakeep 的收藏—整理链路差异',
    // ★ 这里刻意用 BASELINE_KB 的简版，不用 SEED_KB_CONTENT 的详版 ★
    body: '两者都完成了「保存并找回」，共同止步处是「单篇内容理解」——都不做类别级知识的持续增量综合。',
    sourceLabel: 'help.cubox.pro',
    sourceKey: null,
    anchorKeywords: [],
    orderIndex: 3,
  },

  /* ---- kb-career（BASELINE_KB 1 条） ---- */
  {
    blockKey: 'career-ai-role-screening',
    kbId: 'kb-career',
    section: '核心知识',
    title: 'AI 岗与传统研发岗的筛选差异',
    body: 'AI 相关岗位普遍增加一轮技术方案讨论，考察对模型能力边界、数据链路与评测方案的理解，而非只看编码能力。',
    sourceLabel: 'nowcoder.com',
    sourceKey: null,
    anchorKeywords: [],
    orderIndex: 1,
  },
];

/* ==========================================================================
   分歧
   --------------------------------------------------------------------------
   照 klipp-store.js SEED_DISPUTES 迁移。两组都是真实存在的技术分歧，
   两侧论断都成立但条件不同 —— 这是真冲突而非误判。

   种子里状态为 open，对应 store 注释里的「模拟历史遗留的待裁定项」。
   这样工作台从阶段 1 起就有未读角标（与 klipp-01 设计稿一致），
   阶段 5 的裁定屏也无需等 AI Key 就能验证。

   既有结论侧（old）绑定到真实抓取的 arxiv 段落；
   新证据侧（new）在触发它的卡片被真实存入前是 source_only，
   届时由 AI 判定填入真实 chunk。
   ========================================================================== */

export interface SeedDispute {
  id: string;
  kbId: string;
  topic: string;
  why: string;
  oldBlockKey: string;
  oldBody: string;
  oldQuote: string;
  oldSourceLabel: string;
  /** old 侧引文所属来源，用于绑定真实 chunk */
  oldSourceKey: string | null;
  oldCitedBy: number;
  newBody: string;
  newQuote: string;
  newSourceLabel: string;
  outcomes: Record<
    string,
    {
      label: string;
      recommended: boolean;
      effect: string;
      newBlock: { section: BlockSection; title: string; body: string; cite: string } | null;
      archiveBlockKey?: string | null;
      versionSummary: string;
    }
  >;
}

export const SEED_DISPUTES: SeedDispute[] = [
  {
    id: 'dispute-rag',
    kbId: 'kb-product',
    topic: '在中小规模私有语料上，长上下文直接注入能否替代分块 RAG？',
    why: '两侧论断都成立，但成立的条件不同——「中部信息利用率下降」是关于模型注意力分布的实验发现，「全量注入更优」是关于工程总成本的权衡结论。前者不因缓存降价而失效，后者不因 U 形曲线而不成立。因此这不是一个「谁对谁错」的问题。',
    oldBlockKey: 'product-lost-in-middle',
    oldBody:
      '分块检索仍是私有语料问答的默认方案。即使模型标称支持极长上下文，其对上下文中部信息的利用率显著低于首尾——在多文档问答任务中，把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。因此应当通过检索把相关片段提到上下文前部，而不是依赖模型自己在长上下文中定位。',
    // ★ 论文 abstract 真实原文（实测核对）。klipp-store.js 里那句是改写过的。★
    oldQuote:
      'we observe that performance is often highest when relevant information occurs at the beginning or end of the input context, and significantly degrades when models must access relevant information in the middle of long contexts, even for explicitly long-context models.',
    oldSourceLabel: 'arxiv.org · Lost in the Middle ¶4',
    oldSourceKey: 'lost-in-the-middle',
    oldCitedBy: 4,
    newBody:
      '随着 prompt caching 将重复前缀的输入成本降低一个数量级、且长上下文模型在 needle-in-a-haystack 类检索任务上已接近饱和，对总量在数十万 token 以内、更新不频繁的语料，直接全量注入加缓存的方案在工程复杂度、召回上限和端到端延迟三个维度上同时优于自建分块检索链路——不需要维护切块策略、embedding 模型版本、向量库和重排序器。',
    newQuote:
      '缓存命中的输入 token 按显著折扣计费，且缓存前缀可在多次请求间复用，使重复提交同一长上下文的边际成本大幅下降。',
    newSourceLabel: 'platform.openai.com · Prompt caching ¶2',
    outcomes: {
      coexist: {
        label: '两者并存并标注适用条件',
        recommended: true,
        effect: '新增 1 条适用条件知识\n4 个引用块自动挂条件说明',
        newBlock: {
          section: '核心知识',
          title: '适用条件分野：长上下文注入与分块检索的选择',
          body: '语料小于约 20 万 token 且月级以下更新频率 → 优先全量注入加 prompt caching；语料规模更大、需要精确溯源到具体段落、或对首字延迟敏感 → 仍需分块检索。两种方案下都应避免把关键信息放在上下文中部。',
          cite: '两侧共 2 张来源卡片',
        },
        versionSummary: '裁定分歧：新增长上下文与分块检索的适用条件分野',
      },
      adopt_new: {
        label: '采纳新结论',
        recommended: false,
        effect: '4 个引用块需重新校验\n旧结论进入版本历史',
        newBlock: {
          section: '核心知识',
          title: '中小规模语料优先全量注入加缓存',
          body: '对总量数十万 token 以内、更新不频繁的语料，直接全量注入加 prompt caching 在工程复杂度、召回上限与端到端延迟三方面优于自建分块检索链路。旧的「分块检索为默认方案」结论已归档至版本历史。',
          cite: 'platform.openai.com · Prompt caching ¶2',
        },
        archiveBlockKey: 'product-lost-in-middle',
        versionSummary: '裁定分歧：采纳全量注入结论，旧结论归档',
      },
      keep_old: {
        label: '保留旧结论',
        recommended: false,
        effect: '核心知识不变\n新证据保留在分歧区备查',
        newBlock: null,
        versionSummary: '裁定分歧：保留分块检索结论，新证据记入分歧区',
      },
    },
  },
  {
    id: 'dispute-judge',
    kbId: 'kb-eval',
    topic: 'LLM-as-a-Judge 能否替代人工标注作为主要评测手段？',
    why: '一致率与偏差批评并不互斥：80% 是在粗粒度成对偏好任务上测得，偏差批评主要针对细粒度、同质化候选之间的区分。两者描述的是不同任务难度下的表现。',
    oldBlockKey: 'eval-judge-agreement',
    oldBody:
      '强模型作为评判者与人类偏好的一致率可达 80% 以上，与人类标注者之间的一致率相当。因此在多数场景下，LLM-as-a-Judge 可以作为可扩展、可解释的人类偏好近似，替代大规模人工标注。',
    // ★ 论文 abstract 真实原文（实测核对）。klipp-store.js 里那句是改写过的。★
    oldQuote:
      'Our results reveal that strong LLM judges like GPT-4 can match both controlled and crowdsourced human preferences well, achieving over 80% agreement, the same level of agreement between humans.',
    oldSourceLabel: 'arxiv.org · Judging LLM-as-a-Judge ¶4',
    oldSourceKey: 'judging-llm-as-a-judge',
    oldCitedBy: 2,
    newBody:
      '模型评判存在系统性偏差：位置偏见（偏好先出现的答案）、冗长偏好（偏好更长回答）、自我偏好（偏好与自身风格相近的输出）。这些偏差在需细粒度区分的场景中会掩盖真实差异，且不能通过提高评判模型能力自动消除。评测设计本身是需持续投入的工程工作。',
    newQuote: '评测设计本身是一项需要持续投入的工程工作，不存在「换个更强的 judge 就解决」的捷径。',
    newSourceLabel: 'anthropic.com · Challenges in evaluating AI systems ¶9',
    outcomes: {
      coexist: {
        label: '两者并存并标注适用条件',
        recommended: true,
        effect: '新增 1 条适用条件知识\n2 个引用块自动挂条件说明',
        newBlock: {
          section: '核心知识',
          title: '适用条件分野：judge 的可用范围取决于任务粒度',
          body: '粗粒度成对偏好任务 → LLM-as-a-Judge 可作为人工标注的可扩展近似；细粒度、同质化候选之间的区分 → 必须先在本任务上实测 judge 与人工的一致率，并配合位置交换与长度归一化去偏。缺失证据：去偏手段能把偏差压到什么水平。',
          cite: '两侧共 2 张来源卡片',
        },
        versionSummary: '裁定分歧：新增 judge 可用范围的任务粒度判据',
      },
      adopt_new: {
        label: '采纳新结论',
        recommended: false,
        effect: '2 个引用块需重新校验\n旧结论进入版本历史',
        newBlock: {
          section: '核心知识',
          title: 'judge 偏差不可通过提升模型能力消除',
          body: '位置偏见、冗长偏好与自我偏好是系统性偏差，不能通过换更强的评判模型自动消除。评测设计需持续投入工程资源。原「80% 一致率即可替代人工标注」结论已归档。',
          cite: 'anthropic.com · Challenges in evaluating AI systems ¶9',
        },
        archiveBlockKey: 'eval-judge-agreement',
        versionSummary: '裁定分歧：采纳偏差批评，旧一致率结论归档',
      },
      keep_old: {
        label: '保留旧结论',
        recommended: false,
        effect: '核心知识不变\n新证据保留在分歧区备查',
        newBlock: null,
        versionSummary: '裁定分歧：保留一致率结论，偏差批评记入分歧区',
      },
    },
  },
];

/* ==========================================================================
   标签
   --------------------------------------------------------------------------
   种子卡片的三类标签，取自 klipp-store.js SEED_LINKS 对应条目。
   source 一律记 'ai' —— 它们模拟的是 AI 建议的结果。
   ========================================================================== */

export const SEED_CARD_TAGS: Record<string, { topic: string[]; form: string[]; use: string[] }> = {
  'kipply-inference-arithmetic': {
    topic: ['显存优化'],
    form: ['方法论'],
    use: ['面试准备'],
  },
  'lost-in-the-middle': {
    topic: ['长上下文'],
    form: ['论文'],
    use: ['方案评审'],
  },
  'judging-llm-as-a-judge': {
    topic: ['LLM-as-a-Judge'],
    form: ['论文'],
    use: ['评测体系设计', '面试准备'],
  },
  /* Falcon 那张卡片在这里没有条目，是刻意的。
     ★ 标签受类别语境约束 ★
     它的类别还没确认（低置信度，等人裁定），此时生成的标签会基于
     一个未定的语境，确认类别后必然要重新生成 —— 那不如先不生成。
     这与确认屏上「确认类别后三类标签会重新生成」的说法一致。 */
  'hamel-evals': {
    topic: ['Eval 驱动迭代'],
    form: ['方法论'],
    use: ['产品设计'],
  },
};

/**
 * 种子卡片的 AI 产出（摘要三级 + 干货要点）
 * ---------------------------------------------------------------------------
 * ★ 要点的依据不写死 ¶N ★
 * 段落号取决于真实抓取到的正文，而正文会随站点改版变化。
 * 所以这里只给 evidenceQuote（依据句）与 anchorKeywords（关键词兜底），
 * 播种时用 bindQuote() 在真实段落里定位，拿到的才是真实 ¶N。
 *
 * 定位失败时 evidenceChunkIndex 置 null 并在日志里告警 ——
 * 「每条要点可回原文核验」宁可显示「无依据」，也不能给一个编出来的段落号。
 */
export interface SeedPoint {
  text: string;
  /** 该要点在原文中的依据句。英文原文，用于在真实段落里精确定位 */
  evidenceQuote?: string;
  /** 依据句匹配失败时的关键词兜底 */
  anchorKeywords?: string[];
}

export const SEED_CARD_SUMMARIES: Record<
  string,
  {
    summaryShort: string;
    /** 核心摘要，100-250 字。schema 要求，之前漏写导致详情页摘要只有一行 */
    summaryFull: string;
    points: SeedPoint[];
    categoryConf: number;
  }
> = {
  'kipply-inference-arithmetic': {
    summaryShort: '解码阶段受显存带宽而非算力约束，由此可反推批大小与吞吐上界。',
    summaryFull:
      '文章用算术方式拆解 Transformer 推理的成本结构：prefill 阶段是算力受限的，而逐 token 解码阶段每步都要把全部权重从显存搬进计算单元，因此受显存带宽约束而非算力约束。由此可以只用带宽、模型规模与批大小三个量反推吞吐的理论上界，不必先跑基准测试。这个结论决定了优化方向——提高显存效率（量化、KV Cache 压缩、更大批）比堆算力更有效。',
    points: [
      {
        text: '解码阶段是显存带宽受限而非算力受限，因此每步都要把全部权重搬过一遍。',
        evidenceQuote:
          'memory bound would mean that no floperations are occurring',
      },
      {
        text: '批大小很小时必然落在显存带宽受限区间，此时应放弃 kv cache 改付算力代价。',
        evidenceQuote:
          "at batch sizes this low we're bound to be memory bound, and should forego the kv cache and just pay the flops cost instead",
      },
    ],
    categoryConf: 0.9,
  },
  'lost-in-the-middle': {
    summaryShort: '模型对上下文中部信息的利用率显著低于首尾，呈 U 形曲线。',
    summaryFull:
      '论文在多文档问答与键值检索两类任务上测量了相关信息位置对准确率的影响，发现性能呈 U 形曲线：相关信息位于上下文开头或结尾时准确率最高，位于中部时显著下降。这一现象在标称支持极长上下文的模型上同样存在，说明它不是上下文窗口不够长的问题，而是注意力分布的结构性特征。工程含义是：无论采用哪种上下文供给方案，都不应把关键信息放在长上下文的中部。',
    points: [
      {
        text: '把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。',
        evidenceQuote:
          'performance is often highest when relevant information occurs at the beginning or end of the input context',
        anchorKeywords: ['beginning or end', 'middle of long contexts', 'U-shaped'],
      },
      {
        text: '该现象在明确面向长上下文的模型上同样存在，不是窗口不够长的问题。',
        // 原文是 "even for explicitly long-context models"，
        // 我最初凭印象写成 "explicitly designed for long contexts"，定位失败 ——
        // 这正是「依据句必须来自真实抓取结果」的价值：写错会立刻暴露成「无依据」
        evidenceQuote: 'even for explicitly long-context models',
      },
    ],
    categoryConf: 0.86,
  },
  'judging-llm-as-a-judge': {
    summaryShort: '强模型评判与人类偏好一致率可达 80% 以上，与人类标注者之间的一致率相当。',
    summaryFull:
      '论文系统检验了用强模型充当评判者的可行性与边界。一方面，GPT-4 级模型与人类偏好的一致率可达 80% 以上，与两名人类标注者之间的一致率处于同一水平，因此可作为一种可扩展、可解释的人类偏好近似手段。另一方面，论文也明确列出了它的局限：位置偏见、冗长偏好、自我偏好，以及在需要推理的题目上能力不足。这两侧结论并不互斥——高一致率是在粗粒度成对偏好任务上测得的，而偏见批评主要针对细粒度、同质候选之间的区分。',
    points: [
      {
        text: '强模型作为评判者与人类偏好一致率达 80% 以上，与人类标注者间的一致率相当。',
        evidenceQuote:
          'achieving over 80% agreement, the same level of agreement between humans',
      },
      {
        text: '已知局限包括位置偏见、冗长偏好、自我偏好与推理能力不足。',
        evidenceQuote: 'position, verbosity, and self-enhancement biases',
        anchorKeywords: ['position', 'verbosity', 'self-enhancement', 'biases'],
      },
    ],
    categoryConf: 0.92,
  },
  /* Falcon 是低置信度卡片。
     ★ 它同样需要摘要与要点 ★
     分类候选是 analyze 步骤的产出，如果分类跑过了，摘要必然也跑过了。
     只给候选不给摘要会造成「AI 部分跑了一半」这种真实流程里不存在的状态。 */
  'falcon-series': {
    summaryShort: '开源 7B/40B/180B 系列模型，以更低的预训练与推理成本接近同期最强闭源模型。',
    summaryFull:
      '论文介绍 Falcon 系列因果解码器模型（7B / 40B / 180B），重点在两处：一是数据侧——用大规模高质量网页语料替代人工精选混合语料，并公开了 600B token 的网页数据抽样；二是效率侧——Falcon-180B 在显著低于同类的预训练与推理成本下，接近 PaLM-2-Large 的表现。论文同时给出跨基准的详细评测与实现细节。这篇文章在分类上确实跨界：数据管线与训练效率偏基础设施，跨基准评测偏评测方法论，因此归类置信度不高。',
    points: [
      {
        text: '以更低的预训练与推理成本接近同期最强模型，效率而非规模是主要卖点。',
        evidenceQuote:
          'It nears the performance of PaLM-2-Large at a reduced pretraining and inference cost',
      },
      {
        text: '公开了 600B token 的网页数据抽样与模型权重，采用宽松许可。',
        evidenceQuote: 'We release a 600B tokens extract of our web dataset',
      },
    ],
    // 与 lowConfidence.candidates 的最高分保持一致，避免两处数字打架
    categoryConf: 0.62,
  },
  'hamel-evals': {
    summaryShort: '没有评测闭环，模型选择与提示词优化都无从判断方向。',
    summaryFull:
      '文章主张 AI 产品的迭代速度取决于评测闭环的质量，而不是模型选择。作者给出的顺序是：先人工审阅真实输出并归类失败模式，再用这些真实失败样本构建小而准的评测集，最后才谈提示词优化与模型替换。跳过人工审阅直接上自动 judge，通常会得到一个测不出真实问题的高分。这里隐含一个前置条件——评测集必须先覆盖真实失败模式，否则线下分数提升不会反映到线上表现。',
    points: [
      {
        text: '起步阶段应尽可能多地人工审阅数据，而不是先搭自动评测。',
        evidenceQuote: 'When starting, you should examine as much data as possible',
      },
      {
        text: '声称能免去人工看数据的工具不可信；至少要定期人工抽查一部分轨迹。',
        evidenceQuote:
          'Many vendors want to sell you tools that claim to eliminate the need for a human to look at the data',
      },
    ],
    categoryConf: 0.87,
  },
};
