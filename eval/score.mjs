#!/usr/bin/env node
/**
 * 指标计算与混淆矩阵
 * --------------------------------------------------------------------------
 * 读 predictions.csv → 算主次指标 + 混淆矩阵 + Bad Case 清单
 *
 * ⚠ 本脚本未经实测（撰写时本地 shell 不可用）。首次运行请核对输出是否合理。
 *
 * 用法：node score.mjs
 * 输出：metrics.json（机器可读）+ metrics.md（可直接贴进报告）
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

/* 与 run-eval.mjs 的 EVAL_OUTPUT 对应：改进 Prompt 后要对比前后指标
   （见 START-HERE.md 第 7 步），两轮结果需要分别打分而不互相覆盖。 */
const PRED = process.env.EVAL_PRED
  ? (process.env.EVAL_PRED.startsWith('/')
      ? process.env.EVAL_PRED
      : join(DIR, process.env.EVAL_PRED))
  : join(DIR, 'predictions.csv');

if (!existsSync(PRED)) { console.error(`找不到 ${PRED}，请先跑 node run-eval.mjs`); process.exit(1); }

const LABELS = ['ADD', 'ENRICH', 'CONFLICT', 'DUPLICATE', 'IGNORE'];

/* ---- CSV 解析 ---------------------------------------------------------- */
function splitCsvLine(line) {
  const out = []; let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ; }
    else if (ch === ',' && !inQ) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur); return out;
}
const text = readFileSync(PRED, 'utf8');
/* 剥 BOM：predictions.csv 是脚本自己写的、本无 BOM，
   但用户很可能在 Excel 里打开看过再保存 —— 那一步会加上 BOM，
   之后首列键名带 \uFEFF，id 取不到，Bad Case 清单就没法定位样本。
   与 run-eval.mjs 的 parseCsv 保持一致处理。 */
const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
const lines = clean.split('\n').filter(l => l.trim());
const head = splitCsvLine(lines[0]).map(h => h.trim());
const rows = lines.slice(1).map(l => {
  const c = splitCsvLine(l); const o = {};
  head.forEach((h, i) => { o[h] = (c[i] || '').trim(); });
  return o;
});

const valid = rows.filter(r => r.predicted && r.expected);
const failed = rows.filter(r => !r.predicted);

if (!valid.length) { console.error('没有有效预测结果'); process.exit(1); }

/* ---- 主指标：五类判定准确率 -------------------------------------------- */
const correct = valid.filter(r => r.predicted === r.expected);
const accuracy = correct.length / valid.length;

/* ---- 次指标：冲突漏判率 ------------------------------------------------ */
const conflictTruth = valid.filter(r => r.expected === 'CONFLICT');
const conflictMissed = conflictTruth.filter(r => r.predicted !== 'CONFLICT');
const conflictMissRate = conflictTruth.length ? conflictMissed.length / conflictTruth.length : null;

/* ---- 混淆矩阵 ---------------------------------------------------------- */
const cm = {};
LABELS.forEach(a => { cm[a] = {}; LABELS.forEach(b => { cm[a][b] = 0; }); });
valid.forEach(r => { if (cm[r.expected] && cm[r.expected][r.predicted] !== undefined) cm[r.expected][r.predicted]++; });

/* ---- 按类别与难度切片 -------------------------------------------------- */
const perLabel = {};
LABELS.forEach(l => {
  const truth = valid.filter(r => r.expected === l);
  const pred = valid.filter(r => r.predicted === l);
  const tp = truth.filter(r => r.predicted === l).length;
  perLabel[l] = {
    support: truth.length,
    recall: truth.length ? +(tp / truth.length).toFixed(3) : null,
    precision: pred.length ? +(tp / pred.length).toFixed(3) : null,
  };
});

const perDifficulty = {};
['easy', 'medium', 'hard'].forEach(d => {
  const sub = valid.filter(r => (r.difficulty || '').toLowerCase() === d);
  perDifficulty[d] = sub.length ? { n: sub.length, accuracy: +(sub.filter(r => r.predicted === r.expected).length / sub.length).toFixed(3) } : { n: 0, accuracy: null };
});

/* ---- 引用可验证率（幻觉抑制效果） -------------------------------------- */
const withQuote = valid.filter(r => r.quote_verified);
const quoteOk = withQuote.filter(r => r.quote_verified === 'yes').length;
const quoteVerifyRate = withQuote.length ? quoteOk / withQuote.length : null;

/* ---- 依据位置分布（验证 Lost in the Middle 效应） ---------------------- */
const chunkPos = { head: 0, middle: 0, tail: 0, unknown: 0 };
const errChunkPos = { head: 0, middle: 0, tail: 0, unknown: 0 };
valid.forEach(r => {
  const id = Number(r.evidence_chunk_id);
  let bucket = 'unknown';
  if (Number.isFinite(id) && id > 0) bucket = id <= 5 ? 'head' : id <= 20 ? 'middle' : 'tail';
  chunkPos[bucket]++;
  if (r.predicted !== r.expected) errChunkPos[bucket]++;
});

/* ---- Bad Case 清单 ----------------------------------------------------- */
const badCases = valid.filter(r => r.predicted !== r.expected).map(r => ({
  id: r.id, expected: r.expected, predicted: r.predicted, difficulty: r.difficulty,
  url: r.url, reason: r.reason, quote_verified: r.quote_verified,
  evidence_chunk_id: r.evidence_chunk_id,
}));

/* ---- 组装结果 ---------------------------------------------------------- */
const metrics = {
  generatedAt: new Date().toISOString(),
  sampleSize: { total: rows.length, valid: valid.length, failed: failed.length },
  primary: { name: '五类判定准确率', value: +accuracy.toFixed(3), threshold: 0.80, pass: accuracy >= 0.80 },
  secondary: {
    name: '冲突漏判率',
    value: conflictMissRate === null ? null : +conflictMissRate.toFixed(3),
    threshold: 0.15,
    pass: conflictMissRate === null ? null : conflictMissRate <= 0.15,
    detail: { conflictTotal: conflictTruth.length, missed: conflictMissed.length, missedAs: conflictMissed.map(r => r.predicted) },
  },
  confusionMatrix: cm,
  perLabel, perDifficulty,
  quoteVerifyRate: quoteVerifyRate === null ? null : +quoteVerifyRate.toFixed(3),
  evidencePosition: { all: chunkPos, errors: errChunkPos },
  badCaseCount: badCases.length,
};

writeFileSync(join(DIR, 'metrics.json'), JSON.stringify({ metrics, badCases }, null, 2));

/* ---- 生成可贴进报告的 Markdown ----------------------------------------- */
const pct = v => v === null ? '—' : (v * 100).toFixed(1) + '%';
const mark = p => p === null ? '—' : p ? '达标' : '未达标';

let md = `# 评测结果\n\n生成时间：${metrics.generatedAt}\n\n`;
md += `## 样本\n\n总计 ${metrics.sampleSize.total} 条，有效 ${metrics.sampleSize.valid} 条，抓取或调用失败 ${metrics.sampleSize.failed} 条。\n\n`;

md += `## 指标\n\n| 指标 | 数值 | 门槛 | 结论 |\n|---|---:|---:|---|\n`;
md += `| 五类判定准确率（主） | ${pct(metrics.primary.value)} | ≥80% | ${mark(metrics.primary.pass)} |\n`;
md += `| 冲突漏判率（次·高危） | ${pct(metrics.secondary.value)} | ≤15% | ${mark(metrics.secondary.pass)} |\n\n`;

if (conflictTruth.length) {
  md += `冲突样本共 ${conflictTruth.length} 条，漏判 ${conflictMissed.length} 条`;
  if (conflictMissed.length) md += `，被误判为：${conflictMissed.map(r => r.predicted).join('、')}`;
  md += `。\n\n`;
}

md += `## 混淆矩阵\n\n行为人工标注，列为模型判定。\n\n| 标注 \\ 判定 | ${LABELS.join(' | ')} | 小计 |\n|---|${LABELS.map(() => '---:').join('|')}|---:|\n`;
LABELS.forEach(a => {
  const row = LABELS.map(b => {
    const v = cm[a][b];
    return a === b && v ? `**${v}**` : String(v);
  });
  md += `| ${a} | ${row.join(' | ')} | ${perLabel[a].support} |\n`;
});
md += `\n`;

md += `## 按类别\n\n| 类别 | 样本数 | 召回率 | 精确率 |\n|---|---:|---:|---:|\n`;
LABELS.forEach(l => { md += `| ${l} | ${perLabel[l].support} | ${pct(perLabel[l].recall)} | ${pct(perLabel[l].precision)} |\n`; });
md += `\n> 召回率与精确率仅用于定位问题，不作为考核指标（见 README §2.3）。\n\n`;

md += `## 按难度\n\n| 难度 | 样本数 | 准确率 |\n|---|---:|---:|\n`;
['easy', 'medium', 'hard'].forEach(d => { md += `| ${d} | ${perDifficulty[d].n} | ${pct(perDifficulty[d].accuracy)} |\n`; });
md += `\n`;

md += `## 引用可验证率\n\n${pct(quoteVerifyRate)} 的判定给出了能在正文中找到的原文片段。\n\n`;
md += `> 这是幻觉抑制效果的直接度量。若明显低于 90%，说明 Prompt 里「不要改写引用」的约束没生效。\n\n`;

md += `## 判定依据位置分布\n\n| 位置 | 全部样本 | 其中错判 | 错判率 |\n|---|---:|---:|---:|\n`;
['head', 'middle', 'tail', 'unknown'].forEach(k => {
  const all = chunkPos[k], err = errChunkPos[k];
  md += `| ${k === 'head' ? '前部（¶1-5）' : k === 'middle' ? '中部（¶6-20）' : k === 'tail' ? '后部（¶21+）' : '未给出'} | ${all} | ${err} | ${all ? (err / all * 100).toFixed(1) + '%' : '—'} |\n`;
});
md += `\n> 若中部错判率明显高于前后部，则在本产品场景下验证了 Lost in the Middle 效应，\n> 改进方向是分块提炼后再判定，而非直接投喂长上下文。\n\n`;

if (badCases.length) {
  md += `## Bad Case 清单（${badCases.length} 条）\n\n`;
  md += `| ID | 标注 | 判定 | 难度 | 依据位置 | 引用可验证 | 模型理由 |\n|---|---|---|---|---|---|---|\n`;
  badCases.forEach(b => {
    md += `| ${b.id} | ${b.expected} | ${b.predicted} | ${b.difficulty || '—'} | ${b.evidence_chunk_id || '—'} | ${b.quote_verified || '—'} | ${(b.reason || '').replace(/\|/g, '/').slice(0, 80)} |\n`;
  });
  md += `\n**下一步**：人工逐条看这些样本，归类到 README §6 的归因桶，只针对占比最高的 1-2 个桶改 Prompt。\n`;
}

if (failed.length) {
  md += `\n## 失败样本（${failed.length} 条）\n\n`;
  failed.forEach(r => { md += `- ${r.id} ${r.url} — ${r.error}\n`; });
  md += `\n> 登录墙与高反爬站点抓不到是正常的。这类样本应从指标分母中剔除，\n> 并在报告里说明剔除数量与原因。\n`;
}

writeFileSync(join(DIR, 'metrics.md'), md);

/* ---- 控制台摘要 -------------------------------------------------------- */
console.log(`\n样本  有效 ${valid.length} / 总计 ${rows.length}${failed.length ? `（失败 ${failed.length}）` : ''}`);
console.log(`主指标  五类判定准确率 ${pct(metrics.primary.value)}  门槛 80%  ${mark(metrics.primary.pass)}`);
console.log(`次指标  冲突漏判率 ${pct(metrics.secondary.value)}  门槛 15%  ${mark(metrics.secondary.pass)}`);
if (quoteVerifyRate !== null) console.log(`引用可验证率  ${pct(quoteVerifyRate)}`);
console.log(`Bad Case  ${badCases.length} 条`);
console.log(`\n已写入 metrics.json 与 metrics.md`);
console.log(`下一步：人工看 metrics.md 的 Bad Case 清单，做归因分析`);
