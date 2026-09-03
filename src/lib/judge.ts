/**
 * 知识判定 Prompt · TypeScript 移植版
 * ---------------------------------------------------------------------------
 * ★ 本文件是 eval/judge-prompt.mjs 的移植版，两者必须逐字等价 ★
 *
 * 为什么：判定 Prompt 是产品的心脏（judge-prompt.md 文件头原话）。
 * 产品与评测若用不同的 Prompt，评测报告里的准确率就不描述线上行为，
 * eval/ 那 60 条标注也就白做了。
 *
 * 防漂移不靠自律，靠机制：tests/judge-parity.test.ts 同时读取
 * 本文件、eval/judge-prompt.mjs 与 eval/judge-prompt.md，三方逐字比对。
 *
 * 判定规则本身与设计理由见 eval/judge-prompt.md，不在这里重复。
 */

import { BLOCK_SECTIONS, type BlockSection, type ImpactType } from '@/lib/constants';

export const JUDGE_PROMPT_VERSION = 'judge-v1';

/* ==========================================================================
   System Prompt
   ★ 与 eval/judge-prompt.mjs 的 SYSTEM_PROMPT_CORE 逐字一致 ★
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
   ★ 与 eval/judge-prompt.mjs 的 JUDGE_SCHEMA 逐字一致 ★
   ========================================================================== */

export const JUDGE_SCHEMA: Record<string, unknown> = {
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

export const SYSTEM_PROMPT = SYSTEM_PROMPT_CORE + OUTPUT_FORMAT_HINT;

/* ==========================================================================
   User Prompt
   ★ 与 eval/judge-prompt.mjs 的 buildUserPrompt 逐字一致 ★

   blocks 用 0 起始序号（对应 judge-prompt.md §2 模板的 {{@index}}）。
   related_block_index 指的就是这个序号 —— 改成 1 起始会让所有
   ENRICH/CONFLICT/DUPLICATE 的关联对象整体错位一条。
   ========================================================================== */

export interface JudgeKbInput {
  name: string;
  blocks: Array<{ title: string; body: string; cites: string }>;
}

export interface JudgeCardInput {
  title: string;
  site: string;
  chunks: Array<{ id: string; text: string }>;
}

export function buildUserPrompt(kb: JudgeKbInput, card: JudgeCardInput): string {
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

/* ==========================================================================
   输出校验
   --------------------------------------------------------------------------
   这里的每条规则都对应 judge-prompt.md「硬性要求」里的一条。
   校验不通过会把具体错误回灌给模型重试一次（见 src/lib/ai.ts）。
   ========================================================================== */

export interface JudgeOutput {
  type: ImpactType;
  /** 0 起始的既有知识条目序号。ADD/IGNORE 为 null */
  relatedBlockIndex: number | null;
  /** 正文段落编号。IGNORE 因无实质内容时可为 null */
  evidenceChunkId: string | null;
  evidenceQuote: string;
  reason: string;
  confidence: number;
  newBlock: { section: BlockSection; title: string; body: string } | null;
  enrichNote: string | null;
}

const VALID_TYPES: ImpactType[] = ['ADD', 'ENRICH', 'CONFLICT', 'DUPLICATE', 'IGNORE'];

/** 需要指明关联对象的三类（judge-prompt.md 硬性要求第 2 条） */
const NEEDS_RELATED: ImpactType[] = ['DUPLICATE', 'CONFLICT', 'ENRICH'];

/**
 * 把模型给的段落号归一成纯数字字符串。
 * 实测模型会写成 "¶7" 而非 "7"。这是无损差异，在校验层修正，
 * 不值得为它花一次重试的钱与延迟。
 */
export function normalizeChunkId(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isInteger(raw)) return String(raw);
  if (typeof raw !== 'string') return null;
  const m = /\d+/.exec(raw);
  return m ? m[0] : null;
}

export function validateJudge(
  parsed: unknown,
  ctx: { validChunkIds: Set<string>; blockCount: number },
): { ok: true; value: JudgeOutput } | { ok: false; error: string } {
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: '输出不是对象' };
  }
  const o = parsed as Record<string, unknown>;

  const type = typeof o.type === 'string' ? (o.type.trim().toUpperCase() as ImpactType) : null;
  if (!type || !VALID_TYPES.includes(type)) {
    return { ok: false, error: `type 必须是 ${VALID_TYPES.join(' / ')} 之一，收到 "${String(o.type)}"` };
  }

  const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
  if (reason === '') return { ok: false, error: 'reason 为空。必须说明触发了哪条判定规则' };

  const quote = typeof o.evidence_quote === 'string' ? o.evidence_quote.trim() : '';
  const rawChunkId = normalizeChunkId(o.evidence_chunk_id);

  /* IGNORE 是唯一允许无证据的类型 —— judge-prompt.md §3 明确写了
     「IGNORE 因无实质内容时可为 null」。其余四类必须有证据，
     否则「没有依据的判定视为无效」这条硬性要求就没有实现层的落点。 */
  if (type !== 'IGNORE') {
    if (quote === '') {
      return { ok: false, error: `${type} 必须给出 evidence_quote（正文原文片段），不能为空` };
    }
    if (rawChunkId === null) {
      return { ok: false, error: `${type} 必须给出 evidence_chunk_id（正文段落编号）` };
    }
    // ★ 段落号必须真实存在 ★ 编一个不存在的 ¶99 等于引用不可核验
    if (!ctx.validChunkIds.has(rawChunkId)) {
      return {
        ok: false,
        error: `evidence_chunk_id="${rawChunkId}" 不在正文段落编号范围内（有效范围 1-${ctx.validChunkIds.size}）`,
      };
    }
  } else if (rawChunkId !== null && !ctx.validChunkIds.has(rawChunkId)) {
    return {
      ok: false,
      error: `evidence_chunk_id="${rawChunkId}" 不在正文段落编号范围内（有效范围 1-${ctx.validChunkIds.size}）`,
    };
  }

  /* related_block_index：三类必填且必须在范围内 */
  let relatedBlockIndex: number | null = null;
  const rawRelated = o.related_block_index;
  if (typeof rawRelated === 'number' && Number.isInteger(rawRelated)) {
    relatedBlockIndex = rawRelated;
  } else if (typeof rawRelated === 'string' && /^\d+$/.test(rawRelated.trim())) {
    // 模型偶尔把整数写成字符串，这是无损修正，不值得为它重试一次
    relatedBlockIndex = Number.parseInt(rawRelated.trim(), 10);
  }

  if (NEEDS_RELATED.includes(type)) {
    if (relatedBlockIndex === null) {
      return {
        ok: false,
        error: `${type} 必须给出 related_block_index，指明与哪一条既有知识发生关系`,
      };
    }
    if (relatedBlockIndex < 0 || relatedBlockIndex >= ctx.blockCount) {
      return {
        ok: false,
        error: `related_block_index=${relatedBlockIndex} 越界。既有知识条目序号范围是 0-${ctx.blockCount - 1}`,
      };
    }
  } else {
    // ADD/IGNORE 不该有关联对象，模型给了也忽略
    relatedBlockIndex = null;
  }

  /* new_block：ADD 必填 */
  let newBlock: JudgeOutput['newBlock'] = null;
  if (type === 'ADD') {
    const nb = o.new_block;
    if (typeof nb !== 'object' || nb === null) {
      return {
        ok: false,
        error: 'ADD 必须给出 new_block（包含 section、title、body），否则无法写入知识库',
      };
    }
    const b = nb as Record<string, unknown>;
    const section = typeof b.section === 'string' ? b.section.trim() : '';
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    const body = typeof b.body === 'string' ? b.body.trim() : '';

    if (!(BLOCK_SECTIONS as readonly string[]).includes(section)) {
      return {
        ok: false,
        error: `new_block.section 必须是 ${BLOCK_SECTIONS.join(' / ')} 之一，收到 "${section}"`,
      };
    }
    if (title === '') return { ok: false, error: 'new_block.title 为空' };
    if (body === '') return { ok: false, error: 'new_block.body 为空' };

    newBlock = { section: section as BlockSection, title, body };
  }

  /* enrich_note：ENRICH 必填 */
  let enrichNote: string | null = null;
  if (type === 'ENRICH') {
    const note = typeof o.enrich_note === 'string' ? o.enrich_note.trim() : '';
    if (note === '') {
      return { ok: false, error: 'ENRICH 必须给出 enrich_note（补充内容），否则无法追加到既有知识块' };
    }
    enrichNote = note;
  }

  const confidence =
    typeof o.confidence === 'number' && Number.isFinite(o.confidence)
      ? Math.min(1, Math.max(0, o.confidence))
      : 0.5;

  return {
    ok: true,
    value: {
      type,
      relatedBlockIndex,
      evidenceChunkId: rawChunkId,
      evidenceQuote: quote,
      reason,
      confidence,
      newBlock,
      enrichNote,
    },
  };
}
