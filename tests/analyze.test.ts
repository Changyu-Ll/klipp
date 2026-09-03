import { describe, expect, it } from 'vitest';

import { CONF_THRESHOLD, routeByConfidence } from '@/lib/constants';
import { validateCategory, validateSummarize, validateTags } from '@/services/analyze-card';

/**
 * AI 输出校验测试
 * ---------------------------------------------------------------------------
 * 这三个 validate 函数是「AI 输出不可信」这个前提的唯一防线。
 * 每条规则都对应一条产品约束，所以逐条测：
 *
 *   摘要 → 证据段落号必须真实存在（否则引用不可核验）
 *        → 证据不足时必须能返回「不足以总结」（否则会补写事实）
 *   分类 → 只能选给定类别（否则会发明类别）
 *        → 理由必须具体（「内容相关」这种废话不合格，是明文验收标准）
 *   标签 → 三类各自非空、form 唯一
 */

const CHUNKS = new Set(['1', '2', '3', '4', '5']);

describe('摘要输出校验', () => {
  const valid = {
    insufficient: false,
    insufficient_reason: null,
    summary_short: '先问步骤能否枚举，再决定要不要 agent。',
    summary_full:
      '当任务所需步骤可以被预先枚举时，用固定 workflow 组合即可，可预测、可测试、成本可控。只有在任务边界不可预先枚举、且单步失败可被廉价回滚时，才值得付出 agent 自主性带来的不确定性代价。',
    points: [
      { text: '步骤可枚举时用固定 workflow 即可。', evidence_chunk_id: '1', evidence_quote: '原文片段一' },
      { text: '三类编排的失败定位成本依次上升。', evidence_chunk_id: '3', evidence_quote: '原文片段二' },
      { text: '工具设计的影响大于提示词微调。', evidence_chunk_id: '5', evidence_quote: '原文片段三' },
    ],
  };

  it('合规输出通过', () => {
    const r = validateSummarize(valid, CHUNKS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.points.length).toBe(3);
      expect(r.value.insufficient).toBe(false);
    }
  });

  it('★ 证据段落号不存在时拒绝 ★', () => {
    // 编出一个不存在的 ¶99 就等于引用不可核验 —— 用户点进去看不到对应段落
    const r = validateSummarize(
      { ...valid, points: [{ ...valid.points[0]!, evidence_chunk_id: '99' }, ...valid.points.slice(1)] },
      CHUNKS,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('99');
      expect(r.error).toContain('不在正文段落编号范围内');
    }
  });

  it('★ 证据不足时可返回「不足以总结」，且不要求其余字段 ★', () => {
    // 这是「不补写事实」的实现出口。若这条路被堵住，
    // 模型只能硬凑三条要点，等于逼它编造。
    const r = validateSummarize(
      { insufficient: true, insufficient_reason: '正文仅有导航文字，无可提炼结论', points: [] },
      CHUNKS,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.insufficient).toBe(true);
      expect(r.value.insufficientReason).toContain('导航文字');
      expect(r.value.points).toEqual([]);
    }
  });

  it('insufficient 为真但没给理由时，补一个默认理由而非通过空值', () => {
    const r = validateSummarize({ insufficient: true, points: [] }, CHUNKS);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.insufficientReason).toBeTruthy();
  });

  it('要点少于 3 条时拒绝，并提示可用 insufficient', () => {
    const r = validateSummarize({ ...valid, points: valid.points.slice(0, 2) }, CHUNKS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('insufficient');
  });

  it('要点超过 7 条时截断而非报错', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      text: `要点 ${i + 1}`,
      evidence_chunk_id: '2',
      evidence_quote: '片段',
    }));
    const r = validateSummarize({ ...valid, points: many }, CHUNKS);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.points.length).toBe(7);
  });

  it('一句话摘要超长时拒绝（卡片上只有一行位置）', () => {
    const r = validateSummarize({ ...valid, summary_short: '很长的摘要'.repeat(30) }, CHUNKS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('60');
  });

  it('缺 evidence_quote 时拒绝', () => {
    const r = validateSummarize(
      { ...valid, points: [{ ...valid.points[0]!, evidence_quote: '' }, ...valid.points.slice(1)] },
      CHUNKS,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('evidence_quote');
  });

  it('summary_short 或 summary_full 为空时拒绝', () => {
    expect(validateSummarize({ ...valid, summary_short: '' }, CHUNKS).ok).toBe(false);
    expect(validateSummarize({ ...valid, summary_full: '' }, CHUNKS).ok).toBe(false);
  });

  it('非对象输入被拒而不抛异常', () => {
    for (const bad of [null, undefined, 'string', 42, []]) {
      expect(validateSummarize(bad, CHUNKS).ok).toBe(false);
    }
  });
});

describe('类别推荐输出校验', () => {
  const CATS = new Set(['kb-infra', 'kb-eval', 'kb-product', 'kb-career']);

  const valid = {
    candidates: [
      {
        category_id: 'kb-career',
        confidence: 0.62,
        why: '正文大量出现「提前批」「简历投递」「面试轮次」，且明确讨论 AI 岗位的筛选差异，与该类别既有的岗位画像条目主题一致。',
      },
      {
        category_id: 'kb-product',
        confidence: 0.21,
        why: '文中「技术方案讨论」「评测与数据链路」与该类别的 Eval 驱动迭代条目有词面重叠，但正文主体是招聘流程而非产品方法。',
      },
    ],
    suggest_new_category: null,
  };

  it('合规输出通过，并按置信度降序排列', () => {
    const r = validateCategory(
      { ...valid, candidates: [valid.candidates[1]!, valid.candidates[0]!] },
      CATS,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.candidates[0]!.categoryId).toBe('kb-career');
      expect(r.value.candidates[0]!.confidence).toBe(0.62);
    }
  });

  it('★ 不在候选列表里的类别被拒（防止发明类别）★', () => {
    const r = validateCategory(
      { ...valid, candidates: [{ category_id: 'kb-made-up', confidence: 0.9, why: '这是一个模型自己编出来的类别，不在给定候选中。' }] },
      CATS,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('kb-made-up');
  });

  it('★ 空话理由被拒 ★', () => {
    // 「内容相关」这种废话不合格 —— 这是 klipp-spec.md §7.1 的明文验收标准
    for (const vague of ['内容相关', '主题匹配', '比较契合', '属于该类别']) {
      const r = validateCategory(
        { ...valid, candidates: [{ category_id: 'kb-infra', confidence: 0.9, why: vague }] },
        CATS,
      );
      expect(r.ok, `"${vague}" 应被拒绝`).toBe(false);
    }
  });

  it('理由过短被拒', () => {
    const r = validateCategory(
      { ...valid, candidates: [{ category_id: 'kb-infra', confidence: 0.9, why: '相关度高' }] },
      CATS,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('笼统');
  });

  it('置信度越界被拒', () => {
    for (const conf of [-0.1, 1.5, Number.NaN]) {
      const r = validateCategory(
        {
          ...valid,
          candidates: [
            { category_id: 'kb-infra', confidence: conf, why: '这是一段足够长的具体理由，说明正文与该类别的关联。' },
          ],
        },
        CATS,
      );
      expect(r.ok, `confidence=${conf} 应被拒绝`).toBe(false);
    }
  });

  it('candidates 为空被拒', () => {
    expect(validateCategory({ candidates: [], suggest_new_category: null }, CATS).ok).toBe(false);
  });

  it('建议的新类别名被保留（供用户决定要不要新建）', () => {
    const r = validateCategory({ ...valid, suggest_new_category: '前端工程实践' }, CATS);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.suggestNewCategory).toBe('前端工程实践');
  });
});

describe('标签输出校验', () => {
  it('合规输出通过', () => {
    const r = validateTags({ topic: ['KV Cache', '显存优化'], form: ['论文'], use: ['方案评审'] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.topic).toEqual(['KV Cache', '显存优化']);
      expect(r.value.form).toEqual(['论文']);
    }
  });

  it('form 多于 1 个时截断为 1 —— 一篇内容的形态是唯一的', () => {
    const r = validateTags({ topic: ['A'], form: ['论文', '方法论', '观点'], use: ['B'] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.form).toEqual(['论文']);
  });

  it('每类最多 3 个', () => {
    const r = validateTags({ topic: ['a', 'b', 'c', 'd', 'e'], form: ['论文'], use: ['x', 'y', 'z', 'w'] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.topic.length).toBe(3);
      expect(r.value.use.length).toBe(3);
    }
  });

  it('任一类为空时拒绝', () => {
    expect(validateTags({ topic: [], form: ['论文'], use: ['x'] }).ok).toBe(false);
    expect(validateTags({ topic: ['a'], form: [], use: ['x'] }).ok).toBe(false);
    expect(validateTags({ topic: ['a'], form: ['论文'], use: [] }).ok).toBe(false);
  });

  it('去重且剥掉标点', () => {
    const r = validateTags({ topic: ['KV Cache', 'KV Cache', '长上下文。'], form: ['论文'], use: ['方案评审'] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.topic).toContain('长上下文');
      expect(r.value.topic.filter((t) => t === 'KV Cache').length).toBe(1);
    }
  });

  it('过长的标签被过滤掉', () => {
    const r = validateTags({
      topic: ['这是一个特别长的标签名字超过十二个字了'],
      form: ['论文'],
      use: ['x'],
    });
    // 过滤后 topic 为空 → 应拒绝，而不是放一个超长标签进去破坏版式
    expect(r.ok).toBe(false);
  });

  it('缺少某一类时拒绝', () => {
    expect(validateTags({ topic: ['a'], form: ['论文'] }).ok).toBe(false);
  });
});

describe('置信度路由', () => {
  it('阈值与 klipp-store.js 一致', () => {
    expect(CONF_THRESHOLD.AUTO_ACCEPT).toBe(0.8);
    expect(CONF_THRESHOLD.NEED_REVIEW).toBe(0.55);
  });

  it('≥0.80 自动落类', () => {
    expect(routeByConfidence(0.8)).toBe('auto_accept');
    expect(routeByConfidence(0.94)).toBe('auto_accept');
    expect(routeByConfidence(1)).toBe('auto_accept');
  });

  it('0.55–0.79 落类但标待确认', () => {
    expect(routeByConfidence(0.55)).toBe('accept_pending_review');
    expect(routeByConfidence(0.62)).toBe('accept_pending_review');
    expect(routeByConfidence(0.799)).toBe('accept_pending_review');
  });

  it('<0.55 进入待分类确认，不自动落类', () => {
    expect(routeByConfidence(0.54)).toBe('need_user_choice');
    expect(routeByConfidence(0.2)).toBe('need_user_choice');
    expect(routeByConfidence(0)).toBe('need_user_choice');
  });
});
