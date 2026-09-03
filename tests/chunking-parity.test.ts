import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// 产品侧实现（TypeScript）
import { CHUNK_RULES as TS_RULES, chunkText as tsChunkText } from '@/lib/extract';
// 评测侧实现（单一来源，run-eval.mjs 直接导入这份）
// 类型见 eval/chunking.d.ts
import { CHUNK_RULES as JS_RULES, chunkText as jsChunkText } from '../eval/chunking.mjs';

/**
 * 切块一致性测试
 * ---------------------------------------------------------------------------
 * 这个测试存在的唯一目的：让「产品与评测的切块规则必须一致」这件事
 * 由机制保证，而不是靠人记得同步两个文件。
 *
 * 为什么这件事值得一个专门的测试：
 * evidence_chunk_id 的语义是「正文第几段」。两边切块规则一旦不同，
 * 同一篇文章的段落编号就不同，于是：
 *   - 评测报告里的准确率反映不了线上行为
 *   - 知识块的「点回原文 ¶n」会指向错误的段落
 * 而这两件事都不会报错，只会静默地错 —— 正是最该用测试兜住的那类问题。
 */

interface JsChunk {
  id: string;
  text: string;
}

function fixture(name: string): string {
  return readFileSync(join(__dirname, 'fixtures', name), 'utf8');
}

const CASES: Array<{ name: string; text: string }> = [
  {
    name: '空输入',
    text: '',
  },
  {
    name: '全部段落都短于阈值',
    text: '首页\n\n登录\n\n关于我们\n\n下一页',
  },
  {
    name: '常规多段中文',
    text: [
      '解码是逐 token 的自回归过程，每步都要读取全部权重与 KV Cache，因此瓶颈在显存带宽而非算力。这决定了提升吞吐的主要手段是提高显存效率与批大小。',
      '分块检索仍是私有语料问答的默认方案。即使模型标称支持极长上下文，其对上下文中部信息的利用率也显著低于首尾，呈 U 形曲线。',
    ].join('\n\n'),
  },
  {
    name: '英文缩写不应误切',
    text:
      'We evaluate on two tasks, e.g. multi-document QA and key-value retrieval. ' +
      'See Fig. 3 for details. Zheng et al. report over 80% agreement. ' +
      'The value is 3.14 and the domain is example.com in our setup. ' +
      'J. Doe confirmed the result. Performance degrades in the middle.',
  },
  {
    name: '单段超长中文（触发句子级二次切分）',
    text: Array.from({ length: 40 })
      .map(
        (_, i) =>
          `这是第 ${i + 1} 个句子，用于验证超长段落会按句子边界二次切分而不是被硬截断丢弃。`,
      )
      .join(''),
  },
  {
    name: '单句超长无标点（触发硬切）',
    text: 'A'.repeat(2600),
  },
  {
    name: '中英混排超长段',
    text:
      '在多文档问答任务中，把正确答案放在上下文中间位置时准确率明显下降。' +
      'We find that performance is often highest when relevant information occurs at the beginning or end of the input context. ' +
      '因此无论采用哪种上下文供给方案，都应避免把关键信息置于长上下文中部。'.repeat(12),
  },
  {
    name: '真实 arxiv abstract（含 over 80% agreement）',
    text: fixture('arxiv-2306.05685.txt'),
  },
];

describe('切块规则：产品侧与评测侧必须等价', () => {
  it('CHUNK_RULES 参数逐项一致', () => {
    expect(JS_RULES.MIN_PARAGRAPH_LENGTH).toBe(TS_RULES.MIN_PARAGRAPH_LENGTH);
    expect(JS_RULES.MAX_CHUNKS).toBe(TS_RULES.MAX_CHUNKS);
    expect(JS_RULES.TARGET_CHUNK_CHARS).toBe(TS_RULES.TARGET_CHUNK_CHARS);
    expect(JS_RULES.MAX_CHUNK_CHARS).toBe(TS_RULES.MAX_CHUNK_CHARS);
  });

  for (const c of CASES) {
    it(`输出逐字节一致：${c.name}`, () => {
      const ts = tsChunkText(c.text);
      const js = jsChunkText(c.text) as JsChunk[];

      expect(ts.length).toBe(js.length);
      for (let i = 0; i < ts.length; i++) {
        // 编号：TS 用 number，JS 用 string（与 Schema 的 evidence_chunk_id 一致）
        expect(String(ts[i]!.index)).toBe(js[i]!.id);
        expect(ts[i]!.text).toBe(js[i]!.text);
      }
    });
  }
});

describe('切块规则：v2 修掉的具体缺陷', () => {
  it('超长段不再被硬截断丢弃内容', () => {
    // 构造一个远超单块上限的段落，验证内容基本完整保留
    const sentences = Array.from({ length: 60 }).map(
      (_, i) => `第 ${i + 1} 句用于验证内容不丢失，这里补足一些长度让每句都有实际字数。`,
    );
    const text = sentences.join('');
    const chunks = tsChunkText(text);

    const rejoined = chunks.map((c) => c.text).join('');
    // v1 的行为是只留 900 字符；v2 应保留绝大部分
    expect(rejoined.length).toBeGreaterThan(text.length * 0.9);
    // 最后一句必须还在
    expect(chunks.some((c) => c.text.includes('第 60 句'))).toBe(true);
  });

  it('arxiv abstract 里的 over 80% agreement 必须可被定位', () => {
    // 这是 dispute-judge 的核心论断。v1 下它落在第 900 字符之后被截掉，
    // 导致整个分歧的既有结论引文无法绑定真实段落。
    const chunks = tsChunkText(fixture('arxiv-2306.05685.txt'));
    const hit = chunks.find((c) => c.text.includes('achieving over 80% agreement'));
    expect(hit).toBeDefined();
  });

  it('每块长度不超过硬上限', () => {
    for (const c of CASES) {
      for (const chunk of tsChunkText(c.text)) {
        expect(chunk.charCount).toBeLessThanOrEqual(TS_RULES.MAX_CHUNK_CHARS);
      }
    }
  });

  it('段数不超过上限，Prompt 体积可控', () => {
    const huge = Array.from({ length: 500 })
      .map((_, i) => `段落 ${i + 1}：这是一段用于验证段数上限的文本，长度刚好越过最小段落阈值要求。`)
      .join('\n\n');
    const chunks = tsChunkText(huge);
    expect(chunks.length).toBeLessThanOrEqual(TS_RULES.MAX_CHUNKS);
  });

  it('绝不跨段合并：段落语义边界必须保留', () => {
    // 两段都必须超过 MIN_PARAGRAPH_LENGTH（40）才不会被过滤，
    // 同时都短于 TARGET_CHUNK_CHARS（700）以走「整段成块」路径
    const text = [
      '第一段的内容。这里刻意写得足够长以越过最小段落阈值四十个字符的限制，确保它不会在过滤步骤被丢弃掉。',
      '第二段的内容。同样写得足够长以越过最小段落阈值，用来验证两段之间绝不会被合并成同一个块。',
    ].join('\n\n');
    const chunks = tsChunkText(text);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.text).not.toContain('第二段');
    expect(chunks[1]!.text).not.toContain('第一段');
  });
});
