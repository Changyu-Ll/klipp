/* =============================================================================
   原型共用数据
   -----------------------------------------------------------------------------
   三个原型必须渲染完全相同的真实内容 —— 只有视觉语言不同。
   用假文案对比会骗人：短标题让任何设计都好看，
   而真实标题里有 52 字的英文论文名和中英混排，那才是真实考验。
   数据取自本地库（npm run db:seed 后的真实抓取结果）。
   ============================================================================= */

const DATA = {
  stats: { inbox: 8, pending: 2, kbItems: 8, disputes: 2, thisWeek: 3 },

  kbs: [
    { id: 'kb-product', name: 'AI 产品设计与 Agent 落地', items: 4, unread: 1 },
    { id: 'kb-eval', name: '模型评测方法论', items: 2, unread: 1 },
    { id: 'kb-infra', name: 'LLM 推理与服务化', items: 1, unread: 0 },
    { id: 'kb-career', name: '2027 秋招 · AI 产品 / Infra', items: 1, unread: 0 },
  ],

  cards: [
    {
      title: 'Transformer Inference Arithmetic',
      site: 'kipp.ly',
      summary: '解码阶段受显存带宽而非算力约束，由此可反推批大小与吞吐上界。',
      state: 'done',
      kb: 'LLM 推理与服务化',
      impact: 'ADD',
      time: '14:32',
    },
    {
      title: 'Lost in the Middle: How Language Models Use Long Contexts',
      site: 'arxiv.org',
      summary: '模型对上下文中部信息的利用率显著低于首尾，呈 U 形曲线。',
      state: 'done',
      kb: 'AI 产品设计与 Agent 落地',
      impact: 'CONFLICT',
      time: '14:28',
    },
    {
      title: 'The Falcon Series of Open Language Models',
      site: 'arxiv.org',
      summary: '开源 7B/40B/180B 系列模型，以更低的预训练与推理成本接近同期最强闭源模型。',
      state: 'pending',
      kb: null,
      impact: null,
      time: '14:20',
      conf: 62,
    },
    {
      title: 'Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena',
      site: 'arxiv.org',
      summary: '强模型评判与人类偏好一致率可达 80% 以上，与人类标注者之间的一致率相当。',
      state: 'done',
      kb: '模型评测方法论',
      impact: 'CONFLICT',
      time: '昨天',
    },
    {
      title: 'Your AI Product Needs Evals',
      site: 'hamel.dev',
      summary: '没有评测闭环，模型选择与提示词优化都无从判断方向。',
      state: 'done',
      kb: 'AI 产品设计与 Agent 落地',
      impact: 'ENRICH',
      time: '昨天',
    },
    {
      title: 'WSJ · AI 板块（付费墙）',
      site: 'wsj.com',
      summary: '',
      state: 'failed',
      failReason: '需要登录（付费墙）',
      kb: null,
      impact: null,
      time: '3 天前',
    },
    {
      title: 'Excalidraw（纯前端渲染）',
      site: 'excalidraw.com',
      summary: '',
      state: 'failed',
      failReason: '正文提取失败（纯前端渲染）',
      kb: null,
      impact: null,
      time: '3 天前',
    },
  ],

  feed: [
    {
      type: 'ADD',
      kb: 'AI 产品设计与 Agent 落地',
      text: '新增知识：腾讯 Hy4 的数据飞轮与反馈闭环',
      cite: 'xhslink.cn ¶4',
      time: '14:32',
    },
    {
      type: 'CONFLICT',
      kb: '模型评测方法论',
      text: '与既有结论冲突：LLM-as-a-Judge 能否替代人工标注作为主要评测手段？',
      cite: 'arxiv.org · Judging LLM-as-a-Judge ¶2',
      time: '14:28',
      pending: true,
    },
    {
      type: 'CONFLICT',
      kb: 'AI 产品设计与 Agent 落地',
      text: '与既有结论冲突：在中小规模私有语料上，长上下文直接注入能否替代分块 RAG？',
      cite: 'platform.openai.com · Prompt caching',
      time: '昨天',
      pending: true,
    },
    {
      type: 'ENRICH',
      kb: 'AI 产品设计与 Agent 落地',
      text: '为「Eval 驱动迭代」补充前置条件：评测集需先覆盖真实失败模式',
      cite: 'hamel.dev · Your AI Product Needs Evals',
      time: '昨天',
    },
    {
      type: 'ADD',
      kb: 'LLM 推理与服务化',
      text: '新增知识：解码阶段受显存带宽而非算力约束',
      cite: 'kipp.ly ¶8',
      time: '3 天前',
    },
  ],

  silent: [
    { type: 'DUPLICATE', text: '「agent 与 workflow 的区别」已存在，仅追加来源引用', time: '14:32' },
    { type: 'IGNORE', text: '页脚订阅区块与推荐阅读，无实质信息', time: '14:32' },
  ],
};

if (typeof module !== 'undefined') module.exports = DATA;
