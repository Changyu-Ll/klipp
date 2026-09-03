import { describe, expect, it } from 'vitest';

import { makeSnippet } from '@/queries/search';
import { inlineDiff } from '@/services/version-diff';

/**
 * 搜索与 diff 的纯函数
 * ---------------------------------------------------------------------------
 * 这两个函数是自己实现而非用库的，所以必须自己测。
 *
 * makeSnippet 不用 ts_headline：后者依赖分词结果，中文场景下它会把
 * 整段汉字当一个词，返回的高亮范围没有意义。
 *
 * inlineDiff 不用 diff 库：知识块正文是整段重写而非逐字编辑，
 * 字级 LCS 算出来是一堆碎片，反而看不清改了什么。
 */

describe('命中片段截取', () => {
  it('命中词居中，两侧带省略号', () => {
    const text = 'a'.repeat(200) + '关键词' + 'b'.repeat(200);
    const s = makeSnippet(text, '关键词', 20);
    expect(s).toContain('关键词');
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    // 半径 20 → 大约 20 + 3 + 20 + 两个省略号
    expect(s.length).toBeLessThan(50);
  });

  it('命中在开头时不加前置省略号', () => {
    const s = makeSnippet('连续批处理是最有效的优化手段' + 'x'.repeat(100), '连续批处理', 20);
    expect(s.startsWith('…')).toBe(false);
    expect(s).toContain('连续批处理');
  });

  it('命中在结尾时不加后置省略号', () => {
    const s = makeSnippet('x'.repeat(100) + '显存带宽', '显存带宽', 20);
    expect(s.endsWith('…')).toBe(false);
  });

  it('短文本原样返回', () => {
    expect(makeSnippet('很短的正文', '正文')).toBe('很短的正文');
  });

  it('空文本返回空串而不抛错', () => {
    expect(makeSnippet('', 'anything')).toBe('');
  });

  it('多词查询时退而找最长的命中词', () => {
    const text = 'x'.repeat(80) + '前缀复用机制' + 'y'.repeat(80);
    // 整串「前缀复用 不存在的词」找不到，应退化为找「前缀复用」
    const s = makeSnippet(text, '前缀复用 不存在的词', 20);
    expect(s).toContain('前缀复用');
  });

  it('完全没命中时截取开头', () => {
    const text = 'a'.repeat(300);
    const s = makeSnippet(text, '不存在', 30);
    expect(s.length).toBeLessThanOrEqual(61);
    expect(s.endsWith('…')).toBe(true);
  });

  it('大小写不敏感', () => {
    const s = makeSnippet('x'.repeat(80) + 'RadixAttention' + 'y'.repeat(80), 'radixattention', 20);
    expect(s).toContain('RadixAttention');
  });
});

describe('行内 diff', () => {
  it('★ 只标出真正变化的部分，不是整段 ★', () => {
    // 整段都标成红绿会让人看不出改了哪里
    const before = '产品化 LLM 应用的迭代速度取决于评测闭环的质量。评测集可以逐步补全。';
    const after = '产品化 LLM 应用的迭代速度取决于评测闭环的质量。评测集必须先覆盖真实失败模式。';
    const d = inlineDiff(before, after);

    expect(d.removed).toBe('可以逐步补全');
    expect(d.added).toBe('必须先覆盖真实失败模式');
    // 公共前缀不该出现在 diff 里
    expect(d.removed).not.toContain('迭代速度');
    expect(d.added).not.toContain('迭代速度');
  });

  it('纯追加：removed 为空', () => {
    const d = inlineDiff('原有结论。', '原有结论。补充一句。');
    expect(d.removed).toBe('');
    expect(d.added).toBe('补充一句。');
  });

  it('纯删除：added 为空', () => {
    const d = inlineDiff('原有结论。多余的一句。', '原有结论。');
    expect(d.added).toBe('');
    expect(d.removed).toBe('多余的一句。');
  });

  it('完全相同时两侧都为空', () => {
    const d = inlineDiff('一模一样', '一模一样');
    expect(d).toEqual({ removed: '', added: '' });
  });

  it('完全不同时整段进 diff', () => {
    const d = inlineDiff('甲乙丙', '丁戊己');
    expect(d.removed).toBe('甲乙丙');
    expect(d.added).toBe('丁戊己');
  });

  it('空串到有内容', () => {
    const d = inlineDiff('', '新内容');
    expect(d.removed).toBe('');
    expect(d.added).toBe('新内容');
  });

  it('公共前后缀同时存在时只取中段', () => {
    const d = inlineDiff('前缀AAA后缀', '前缀BBB后缀');
    expect(d.removed).toBe('AAA');
    expect(d.added).toBe('BBB');
  });

  it('不会因前后缀重叠而算出负长度', () => {
    // 「aaa」→「aaaaa」：前缀与后缀在扫描时可能重叠，
    // 若不限制 maxEnd 会算出错乱的切片
    const d = inlineDiff('aaa', 'aaaaa');
    expect(d.removed).toBe('');
    expect(d.added).toBe('aa');
    expect(d.removed.length).toBeGreaterThanOrEqual(0);
    expect(d.added.length).toBeGreaterThanOrEqual(0);
  });

  it('反向：长变短同样不错乱', () => {
    const d = inlineDiff('aaaaa', 'aaa');
    expect(d.added).toBe('');
    expect(d.removed).toBe('aa');
  });
});
