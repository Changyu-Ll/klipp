/**
 * 知识判定 Prompt · 单一来源
 * ===========================================================================
 * ★ 本文件是判定 Prompt 的唯一可执行定义，被三处使用 ★
 *   1. eval/run-eval.mjs      评测跑批
 *   2. src/lib/judge.ts       产品运行时（TypeScript 移植版）
 *   3. eval/judge-prompt.md   规格文档（人读版，本文件与它逐字对齐）
 *
 * judge-prompt.md 文件头明确写了「§1 的 System Prompt 与 §3 的 Schema
 * 会被产品实现直接采用」，并要求改动时同步 run-eval.mjs、labeling-guide.md
 * 与产品代码三处。靠人记得同步三个文件是不现实的，所以抽成本模块 +
 * 一个 parity 测试（tests/judge-parity.test.ts）机械保证：
 *   - 本文件的 SYSTEM_PROMPT 必须逐字等于 judge-prompt.md §1 代码块
 *   - src/lib/judge.ts 的常量必须逐字等于本文件
 * 改了一处忘了另一处，`npm test` 会红。
 *
 * ---------------------------------------------------------------------------
 * 2026-08 统一记录（改动前 run-eval.mjs 与 judge-prompt.md 已不一致）
 *
 * 差异一：run-eval.mjs 把 §1 的多行缩进压成了单行。语义相同，但两份文本
 *        不再逐字一致，无法用测试保证同步。
 * 差异二：★ run-eval.mjs 的输出格式说明里没有 new_block 与 enrich_note ★
 *        judge-prompt.md §3 Schema 有这两个字段。
 *        评测只比对 type 字段，所以缺了不影响评测打分 ——
 *        但产品必须靠 new_block 写入知识块、靠 enrich_note 追加补充说明，
 *        缺了整个阶段 4 就落不了地。
 *        若产品自己补上这两个字段，产品与评测跑的就是两个不同的 Prompt，
 *        评测出的准确率也就不再描述线上行为。
 *
 * 统一为：以 judge-prompt.md §1/§3 为准（文档头声明它是被采用的那份），
 *        补齐 new_block 与 enrich_note，两边共用本模块。
 * ===========================================================================
 */

export const JUDGE_PROMPT_VERSION = 'judge-v1';

/* ==========================================================================
   System Prompt
   --------------------------------------------------------------------------
   ★ 与 judge-prompt.md §1 代码块逐字一致，不要改动 ★
   顺序检查的设计理由见 judge-prompt.md §4.1：
   让模型「选最合适的一类」会系统性偏向 ADD（不需要比对既有知识，认知成本最低），
   造成 CONFLICT 漏判 —— 而那正是最不能接受的错误类型。
   ========================================================================== */

export const SYSTEM_PROMPT_CORE = `你是一个知识库增量整理助手。你的任务是判断一篇新文章对某个已有知识库产生什么影响。

你必须从以下五类中选择恰好一个，按顺序检查，第一个命中的即为结论：

1. IGNORE —— 正文无可提炼的知识点，或与目标类别无关。
   典型：产品营销页、纯导航或索引页、招聘广告、只报道事件而不解释原理的快讯、
   内容主体在视频或图片中而正文仅有一两句话。

2. DUPLICATE —— 正文的核心结论与知识库中某条既有结论实质相同，只是表述不同。
   判断方法：把正文结论和既有结论各压缩成一句话，若两句话在做同一个断言，即为 DUPLICATE。
   注意：仅重复既有结论算 DUPLICATE；重复之后又补充了条件或证据，则属于 ENRICH。

3. CONFLICT —— 正文的结论与某条既有结论矛盾，且两者都有依据，不是简单的对错问题。
   必须同时满足两个条件：
   （a）新结论否定或限制了既有结论的成立；
   （b）两侧都有依据，而非一方明显错误或已过时。
   反例（这些都不是 CONFLICT）：
   - 新结论只是给既有结论加限制条件，没有否定它 → 属于 ENRICH
   - 新结论明显错误或已过时 → 属于 IGNORE
   - 新结论与既有结论讨论的不是同一件事 → 属于 ADD
   自查：若要把两条都写进知识库，是否需要额外说明「各自在什么条件下成立」？
        需要则为 CONFLICT，不需要则为 ENRICH。

4. ENRICH —— 正文补充了某条既有结论的适用条件、例子或证据，但不改变该结论本身。
   三种形态：加条件、加具体例子、加数据证据。
   自查：这个结论能否脱离既有结论独立成立？
        能独立成立、单独拿出来也是一条完整知识 → 属于 ADD
        必须依附于某条既有结论才有意义 → 属于 ENRICH
   若正文同时包含独立新结论和依附性补充，按更重的判，即判 ADD。

5. ADD —— 前四类都不命中。正文提出了知识库中不存在的独立结论。

硬性要求：
- 必须引用正文中的具体片段作为判定依据。没有依据的判定视为无效。
- 判定为 DUPLICATE、CONFLICT、ENRICH 时，必须指明是与哪一条既有知识发生关系。
- 若正文证据不足以支撑任何判定，返回 IGNORE 并在 reason 中说明「证据不足」。
- 不要为了给出结论而推断正文没有明确表达的内容。
- 严格按给定 JSON Schema 输出，不要输出任何额外文字。`;

/* ==========================================================================
   输出 Schema
   --------------------------------------------------------------------------
   ★ 与 judge-prompt.md §3 逐字一致 ★
   json_schema strict 模式直接下发；json_object 模式拼进 System Prompt 尾部。
   ========================================================================== */

export const JUDGE_SCHEMA = {
  type: 'object',
  required: ['type', 'reason', 'evidence_chunk_id', 'evidence_quote'],
  properties: {
    type: {
      type: 'string',
      enum: ['ADD', 'ENRICH', 'CONFLICT', 'DUPLICATE', 'IGNORE'],
    },
    related_block_index: {
      type: ['integer', 'null'],
      description:
        'ENRICH/CONFLICT/DUPLICATE 时必填，指向既有知识条目的序号；ADD/IGNORE 填 null',
    },
    evidence_chunk_id: {
      type: ['string', 'null'],
      description: "判定依据所在的正文段落编号，如 '7'。IGNORE 因无实质内容时可为 null",
    },
    evidence_quote: {
      type: 'string',
      description: '判定依据的原文片段，必须是正文中的连续文本，不要改写',
    },
    reason: {
      type: 'string',
      description: '一到两句话说明为什么是这一类。必须指出触发了哪条判定规则',
    },
    confidence: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: '仅用于路由，不作为正确性证明',
    },
    new_block: {
      type: ['object', 'null'],
      description: 'ADD 时给出要写入的知识块；其他类型为 null',
      properties: {
        section: { type: 'string', enum: ['核心知识', '方法与实践', '案例与证据'] },
        title: { type: 'string' },
        body: { type: 'string' },
      },
    },
    enrich_note: {
      type: ['string', 'null'],
      description: 'ENRICH 时给出补充内容；其他类型为 null',
    },
  },
};

/**
 * json_object 模式下追加的输出格式说明。
 * 该模式服务端不强制 Schema，必须在 Prompt 里把字段讲清楚。
 * ★ 字段集合必须与 JUDGE_SCHEMA 完全一致 ★ —— 少一个字段，
 * 产品就少一块拼图（缺 new_block 则 ADD 无内容可写）。
 */
export const OUTPUT_FORMAT_HINT = `

输出 JSON 格式：
{
  "type": "ADD | ENRICH | CONFLICT | DUPLICATE | IGNORE",
  "related_block_index": 整数或 null（ENRICH/CONFLICT/DUPLICATE 必填，指向既有知识条目的序号；ADD/IGNORE 填 null）,
  "evidence_chunk_id": "段落编号字符串或 null",
  "evidence_quote": "正文原文片段，必须是正文中的连续文本，不要改写",
  "reason": "一到两句话说明触发了哪条判定规则",
  "confidence": 0 到 1 的数字,
  "new_block": null 或 {"section":"核心知识|方法与实践|案例与证据","title":"知识点标题","body":"知识点正文，说明结论及其成立条件"}（仅 ADD 时给出）,
  "enrich_note": null 或 "补充说明文字"（仅 ENRICH 时给出）
}`;

/** json_object 模式用的完整 System Prompt */
export const SYSTEM_PROMPT = SYSTEM_PROMPT_CORE + OUTPUT_FORMAT_HINT;

/* ==========================================================================
   User Prompt
   --------------------------------------------------------------------------
   ★ 与 judge-prompt.md §2 模板逐字一致 ★
   注意 blocks 用 0 起始的序号（对应模板里的 {{@index}}），
   related_block_index 指的就是这个序号。改成 1 起始会让所有
   ENRICH/CONFLICT/DUPLICATE 的关联对象错位一条。
   ========================================================================== */

/**
 * @param {{ name: string, blocks: Array<{title:string, body:string, cites:string}> }} kb
 * @param {{ title: string, site: string, chunks: Array<{id:string, text:string}> }} card
 */
export function buildUserPrompt(kb, card) {
  const blocksText = kb.blocks
    .map((b, i) => `[${i}] ${b.title}\n${b.body}\n（来源：${b.cites}）`)
    .join('\n\n');
  const chunksText = card.chunks.map((c) => `[¶${c.id}] ${c.text}`).join('\n\n');

  return `## 目标知识库：${kb.name}

### 该知识库已有的知识条目

${blocksText}

### 待判定的新文章

标题：${card.title}
来源站点：${card.site}

正文（已按段落编号）：
${chunksText}

---

请判断这篇文章对上述知识库的影响，按 System Prompt 中的五类顺序检查后给出结论。`;
}

/** 五个判定类型，顺序即检查顺序 */
export const JUDGE_TYPES = ['IGNORE', 'DUPLICATE', 'CONFLICT', 'ENRICH', 'ADD'];

/** 知识块分区枚举，与 Schema 的 new_block.section 一致 */
export const BLOCK_SECTIONS = ['核心知识', '方法与实践', '案例与证据'];
