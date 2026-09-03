import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  JUDGE_SCHEMA as TS_SCHEMA,
  SYSTEM_PROMPT as TS_SYSTEM,
  SYSTEM_PROMPT_CORE as TS_CORE,
  buildUserPrompt as tsBuildUserPrompt,
  validateJudge,
} from '@/lib/judge';
// 评测侧实现（单一来源，run-eval.mjs 直接导入这份；类型见 eval/judge-prompt.d.ts）
import {
  JUDGE_SCHEMA as JS_SCHEMA,
  SYSTEM_PROMPT as JS_SYSTEM,
  SYSTEM_PROMPT_CORE as JS_CORE,
  buildUserPrompt as jsBuildUserPrompt,
} from '../eval/judge-prompt.mjs';

/**
 * 判定 Prompt 三方一致性测试
 * ---------------------------------------------------------------------------
 * judge-prompt.md 开头写着「这份 Prompt 是产品的心脏」，并要求改动时
 * 同步三处：run-eval.mjs、labeling-guide.md、产品代码。
 *
 * 靠人记得同步三个文件是不现实的。这组测试把它变成机制：
 *
 *   eval/judge-prompt.md   规格文档（人读）
 *   eval/judge-prompt.mjs  评测用（run-eval.mjs 导入）
 *   src/lib/judge.ts       产品用
 *
 * 三者的 System Prompt 与 Schema 必须逐字一致。任一处改了忘了同步，
 * 这里立刻红 —— 而不是等到评测报告的数字与线上行为对不上时才发现。
 */

const MD_PATH = join(__dirname, '..', 'eval', 'judge-prompt.md');

/** 从 judge-prompt.md 里抠出 §1 的 System Prompt 代码块 */
function extractSystemPromptFromMd(): string {
  const md = readFileSync(MD_PATH, 'utf8');
  const start = md.indexOf('## 1. System Prompt');
  expect(start, 'judge-prompt.md 里找不到 §1 System Prompt 小节').toBeGreaterThan(-1);

  const fenceStart = md.indexOf('```', start);
  const bodyStart = md.indexOf('\n', fenceStart) + 1;
  const fenceEnd = md.indexOf('```', bodyStart);
  return md.slice(bodyStart, fenceEnd).trimEnd();
}

/** 从 judge-prompt.md 里抠出 §3 的输出 Schema */
function extractSchemaFromMd(): Record<string, unknown> {
  const md = readFileSync(MD_PATH, 'utf8');
  const start = md.indexOf('## 3. 输出 Schema');
  expect(start, 'judge-prompt.md 里找不到 §3 输出 Schema 小节').toBeGreaterThan(-1);

  const fenceStart = md.indexOf('```json', start);
  const bodyStart = md.indexOf('\n', fenceStart) + 1;
  const fenceEnd = md.indexOf('```', bodyStart);
  return JSON.parse(md.slice(bodyStart, fenceEnd)) as Record<string, unknown>;
}

describe('判定 Prompt 三方一致', () => {
  it('★ System Prompt 与 judge-prompt.md §1 逐字一致 ★', () => {
    const fromMd = extractSystemPromptFromMd();
    // 核心部分必须与文档完全相同。OUTPUT_FORMAT_HINT 是 json_object 模式的补充，
    // 不属于 §1，所以比对的是 CORE。
    expect(TS_CORE).toBe(fromMd);
    expect(JS_CORE).toBe(fromMd);
  });

  it('评测侧与产品侧的 System Prompt 完全相同', () => {
    // 这条是最要紧的：两边不同，评测出的准确率就不描述线上行为
    expect(TS_SYSTEM).toBe(JS_SYSTEM);
  });

  it('★ Schema 与 judge-prompt.md §3 逐字一致 ★', () => {
    const fromMd = extractSchemaFromMd();
    expect(TS_SCHEMA).toEqual(fromMd);
    expect(JS_SCHEMA).toEqual(fromMd);
  });

  it('Schema 含 new_block 与 enrich_note —— 缺了产品就写不了知识块', () => {
    const props = (TS_SCHEMA.properties ?? {}) as Record<string, unknown>;
    expect(props.new_block, 'ADD 靠它写入知识块').toBeDefined();
    expect(props.enrich_note, 'ENRICH 靠它追加补充说明').toBeDefined();
  });

  it('输出格式说明覆盖 Schema 的全部字段', () => {
    // json_object 模式下服务端不强制 Schema，Prompt 里漏讲一个字段，
    // 模型就不会输出它。这条检查防止两者脱节。
    const props = Object.keys((TS_SCHEMA.properties ?? {}) as Record<string, unknown>);
    for (const key of props) {
      expect(TS_SYSTEM, `输出格式说明里缺少字段 ${key}`).toContain(`"${key}"`);
    }
  });

  it('User Prompt 拼装结果逐字一致', () => {
    const kb = {
      name: 'AI 产品设计与 Agent 落地',
      blocks: [
        { title: '标题一', body: '正文一', cites: 'a.com · 文章一' },
        { title: '标题二', body: '正文二', cites: 'b.com · 文章二' },
      ],
    };
    const card = {
      title: '待判定文章',
      site: 'example.com',
      chunks: [
        { id: '1', text: '第一段内容' },
        { id: '2', text: '第二段内容' },
      ],
    };
    expect(tsBuildUserPrompt(kb, card)).toBe(jsBuildUserPrompt(kb, card));
  });

  it('★ 既有知识条目用 0 起始序号 ★', () => {
    // related_block_index 指向的就是这个序号。
    // 改成 1 起始会让所有 ENRICH/CONFLICT/DUPLICATE 的关联对象整体错位一条 ——
    // 而且不会报错，只会静默关联到错误的知识块。
    const prompt = tsBuildUserPrompt(
      { name: 'kb', blocks: [{ title: 'T0', body: 'B0', cites: 'c0' }] },
      { title: 't', site: 's', chunks: [{ id: '1', text: 'x' }] },
    );
    expect(prompt).toContain('[0] T0');
    expect(prompt).not.toContain('[1] T0');
  });

  it('正文段落用 ¶ 前缀编号', () => {
    const prompt = tsBuildUserPrompt(
      { name: 'kb', blocks: [] },
      { title: 't', site: 's', chunks: [{ id: '7', text: '第七段' }] },
    );
    expect(prompt).toContain('[¶7] 第七段');
  });
});

describe('判定输出校验', () => {
  const ctx = { validChunkIds: new Set(['1', '2', '3']), blockCount: 3 };

  it('合规的 ADD 通过', () => {
    const r = validateJudge(
      {
        type: 'ADD',
        related_block_index: null,
        evidence_chunk_id: '2',
        evidence_quote: '原文片段',
        reason: '触发第 5 条：前四类都不命中，正文提出了独立新结论。',
        confidence: 0.86,
        new_block: { section: '核心知识', title: '新知识点', body: '正文内容' },
        enrich_note: null,
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.type).toBe('ADD');
      expect(r.value.newBlock?.section).toBe('核心知识');
    }
  });

  it('★ ADD 缺 new_block 时拒绝 —— 否则无内容可写入 ★', () => {
    const r = validateJudge(
      {
        type: 'ADD',
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
        new_block: null,
      },
      ctx,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('new_block');
  });

  it('new_block.section 不在三个枚举内时拒绝', () => {
    const r = validateJudge(
      {
        type: 'ADD',
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
        new_block: { section: '其他', title: 't', body: 'b' },
      },
      ctx,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('section');
  });

  it('★ ENRICH 缺 enrich_note 时拒绝 ★', () => {
    const r = validateJudge(
      {
        type: 'ENRICH',
        related_block_index: 1,
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
        enrich_note: '',
      },
      ctx,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('enrich_note');
  });

  it('★ DUPLICATE/CONFLICT/ENRICH 必须指明关联的既有知识 ★', () => {
    // judge-prompt.md 硬性要求第 2 条
    for (const type of ['DUPLICATE', 'CONFLICT', 'ENRICH']) {
      const r = validateJudge(
        {
          type,
          related_block_index: null,
          evidence_chunk_id: '1',
          evidence_quote: 'x',
          reason: 'r',
          enrich_note: type === 'ENRICH' ? '补充' : null,
        },
        ctx,
      );
      expect(r.ok, `${type} 缺 related_block_index 应被拒绝`).toBe(false);
    }
  });

  it('related_block_index 越界时拒绝', () => {
    const r = validateJudge(
      {
        type: 'DUPLICATE',
        related_block_index: 9,
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
      },
      ctx,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('越界');
  });

  it('字符串形式的整数序号被无损修正，不浪费一次重试', () => {
    const r = validateJudge(
      {
        type: 'DUPLICATE',
        related_block_index: '1',
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.relatedBlockIndex).toBe(1);
  });

  it('★ 证据段落号不存在时拒绝 ★', () => {
    const r = validateJudge(
      {
        type: 'ADD',
        evidence_chunk_id: '99',
        evidence_quote: 'x',
        reason: 'r',
        new_block: { section: '核心知识', title: 't', body: 'b' },
      },
      ctx,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('99');
  });

  it('★ 非 IGNORE 类型必须有证据 ★', () => {
    // 「没有依据的判定视为无效」—— 硬性要求第 1 条
    for (const type of ['ADD', 'ENRICH', 'CONFLICT', 'DUPLICATE']) {
      const r = validateJudge(
        { type, related_block_index: 0, evidence_chunk_id: '1', evidence_quote: '', reason: 'r' },
        ctx,
      );
      expect(r.ok, `${type} 缺 evidence_quote 应被拒绝`).toBe(false);
    }
  });

  it('IGNORE 允许无证据（§3 明确写了可为 null）', () => {
    const r = validateJudge(
      {
        type: 'IGNORE',
        related_block_index: null,
        evidence_chunk_id: null,
        evidence_quote: '',
        reason: '证据不足：正文仅为导航链接，无可提炼的知识点。',
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.type).toBe('IGNORE');
      expect(r.value.evidenceChunkId).toBeNull();
    }
  });

  it('reason 为空时拒绝', () => {
    const r = validateJudge(
      { type: 'IGNORE', evidence_chunk_id: null, evidence_quote: '', reason: '' },
      ctx,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('reason');
  });

  it('未知 type 被拒', () => {
    for (const type of ['UPDATE', 'MERGE', '', null, 42]) {
      const r = validateJudge(
        { type, evidence_chunk_id: '1', evidence_quote: 'x', reason: 'r' },
        ctx,
      );
      expect(r.ok, `type=${String(type)} 应被拒绝`).toBe(false);
    }
  });

  it('ADD/IGNORE 上的多余 related_block_index 被忽略', () => {
    const r = validateJudge(
      {
        type: 'ADD',
        related_block_index: 2,
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
        new_block: { section: '案例与证据', title: 't', body: 'b' },
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.relatedBlockIndex).toBeNull();
  });

  it('confidence 缺失时给默认值而非报错（它只用于路由）', () => {
    const r = validateJudge(
      {
        type: 'ADD',
        evidence_chunk_id: '1',
        evidence_quote: 'x',
        reason: 'r',
        new_block: { section: '核心知识', title: 't', body: 'b' },
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.confidence).toBe(0.5);
  });
});
