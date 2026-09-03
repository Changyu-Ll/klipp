#!/usr/bin/env node
/**
 * 评测跑批脚本
 * --------------------------------------------------------------------------
 * 读 dataset.csv → 抓取正文 → 调 LLM 判定 → 写 predictions.csv
 *
 * ⚠ 本脚本未经实测（撰写时本地 shell 不可用）。首次运行请先用 --limit 2 小批试跑。
 *
 * 用法：
 *   export AI_API_KEY=sk-xxx
 *   export AI_BASE_URL=https://api.deepseek.com/v1
 *   export AI_MODEL=deepseek-chat
 *   node run-eval.mjs                 # 跑全量
 *   node run-eval.mjs --limit 2       # 只跑前 2 条，验证链路
 *   node run-eval.mjs --resume        # 跳过已有结果的行，断点续跑
 *
 * 依赖：
 *   cd /Users/sorennali/.workbuddy/binaries/node/workspace
 *   npm install @mozilla/readability jsdom
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/* 切块规则的唯一来源。产品侧（src/lib/extract.ts）是它的 TypeScript 移植版，
   主项目有单测对两者逐字节比对，防止漂移。改切块规则请改 chunking.mjs。 */
import { CHUNK_VERSION, chunkText } from './chunking.mjs';
/* 判定 Prompt 与 Schema 的唯一来源。产品侧（src/lib/judge.ts）是它的 TypeScript
   移植版，主项目有 parity 测试对三处逐字比对（本模块、TS 版、judge-prompt.md）。
   改 Prompt 请改 judge-prompt.mjs，不要在这里就地改。 */
import { JUDGE_PROMPT_VERSION, SYSTEM_PROMPT, buildUserPrompt } from './judge-prompt.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));

/* 数据集与输出路径可用环境变量覆盖。
   动机：首轮跑批前需要验证「抓取 → 调模型 → 写 CSV」这条链路是否通，
   但 dataset.csv 尚未标注完，而脚本（正确地）拒绝在无标注时运行。
   路径硬编码会逼人去改真实评测集来做验证 —— 那是很容易忘记还原的操作。

   另一个用途见 START-HERE.md 第 7 步：改进 Prompt 后要复跑并对比前后指标，
   用 EVAL_OUTPUT 指向不同文件就不必手动备份改名。 */
const DATASET = process.env.EVAL_DATASET
  ? (process.env.EVAL_DATASET.startsWith('/')
      ? process.env.EVAL_DATASET
      : join(DIR, process.env.EVAL_DATASET))
  : join(DIR, 'dataset.csv');
const OUTPUT = process.env.EVAL_OUTPUT
  ? (process.env.EVAL_OUTPUT.startsWith('/')
      ? process.env.EVAL_OUTPUT
      : join(DIR, process.env.EVAL_OUTPUT))
  : join(DIR, 'predictions.csv');
const CACHE = join(DIR, '.fetch-cache.json');

const API_KEY = process.env.AI_API_KEY;
const BASE_URL = (process.env.AI_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/$/, '');
const MODEL = process.env.AI_MODEL || 'deepseek-chat';

if (!API_KEY) { console.error('缺少 AI_API_KEY 环境变量'); process.exit(1); }

const argv = process.argv.slice(2);
const LIMIT = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : Infinity;
const RESUME = argv.includes('--resume');

/* ---- 依赖载入 -----------------------------------------------------------
   ★ ESM 的 import 不认 NODE_PATH（Node 既定行为），故用 createRequire 显式解析。
   可用 KLIPP_MODULES 环境变量指定 node_modules 目录。 */
import { createRequire } from 'node:module';

let Readability, JSDOM;
{
  const candidates = [
    process.env.KLIPP_MODULES,
    join(DIR, 'node_modules'),
    join(DIR, '..', 'node_modules'),
    '/Users/sorennali/.workbuddy/binaries/node/workspace/node_modules',
  ].filter(Boolean);

  let loaded = false, lastErr = '';
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    try {
      const req = createRequire(join(dir, 'noop.js'));
      Readability = req('@mozilla/readability').Readability;
      JSDOM = req('jsdom').JSDOM;
      loaded = true;
      break;
    } catch (e) { lastErr = String(e.message || e); }
  }
  if (!loaded) {
    console.error('找不到依赖 @mozilla/readability 与 jsdom。');
    console.error('\n方式一：cd ' + DIR + ' && npm install @mozilla/readability jsdom');
    console.error('方式二：KLIPP_MODULES=/path/to/node_modules node run-eval.mjs');
    if (lastErr) console.error('\n最后一次错误：' + lastErr);
    process.exit(1);
  }
}

/* ---- 基线知识库（与 klipp-store.js 的 SEED_KB_CONTENT 保持一致） -------
   ★ 修改 store 里的种子内容后，这里必须同步，否则评测结果不可复现。★ */
const BASELINE_KB = {
  'kb-infra': {
    name: 'LLM 推理与服务化',
    blocks: [
      { title: '解码阶段受显存带宽而非算力约束',
        body: '解码是逐 token 的自回归过程，每步都要读取全部权重与 KV Cache，因此瓶颈在显存带宽而非算力。这决定了提升吞吐的主要手段是提高显存效率与批大小，而非单纯堆算力。',
        cites: 'kipp.ly · Transformer Inference Arithmetic' },
      /* ★ 这一条必须与种子保持同步 ★
         它是种子 kb-infra v2 新增的知识块（见 scripts/seed-data.ts）。
         BASELINE_KB 代表「评测开始时知识库里已经有什么」，
         漏掉它会让评测结果失真：若某篇评测文章正好讲这个论点，
         模型看不到库里已有，就会判 ADD，而正确答案是 DUPLICATE。

         klipp-spec.md 开篇要求 BASELINE_KB 与种子内容一致，
         否则评测不可复现 —— 改种子知识块时这里要一起改。 */
      { title: '小批量场景下 KV Cache 可能不划算',
        body: '批大小很小时瓶颈在显存带宽而非算力，此时读取 KV Cache 的带宽开销可能超过重算注意力的算力开销。这种场景下应放弃 KV Cache、直接付算力成本。',
        cites: 'kipp.ly · Transformer Inference Arithmetic' },
    ],
  },
  'kb-eval': {
    name: '模型评测方法论',
    blocks: [
      { title: '线下 eval 与线上表现常不一致',
        body: '评测集与线上分布脱节是最常见原因。应定期用线上真实失败样本回补评测集，而不是只在初期构建一次。',
        cites: 'eugeneyan.com' },
      { title: 'LLM-as-a-Judge 与人类偏好的一致率',
        body: '强模型作为评判者与人类偏好的一致率可达 80% 以上，与人类标注者之间的一致率相当。需注意该数据是在粗粒度成对偏好任务上测得的。',
        cites: 'arxiv.org · Judging LLM-as-a-Judge' },
    ],
  },
  'kb-product': {
    name: 'AI 产品设计与 Agent 落地',
    blocks: [
      { title: 'Eval 驱动迭代：没有评测集就没有迭代方向',
        body: '产品化 LLM 应用的迭代速度取决于评测闭环的质量，而不是模型选择。应先用真实失败样本构建小而准的评测集，再谈提示词优化与模型替换。',
        cites: 'hamel.dev · Your AI product needs evals' },
      { title: '上下文中部信息利用率显著低于首尾',
        body: '在多文档问答任务中，把正确答案放在上下文中间位置时准确率明显下降，呈 U 形曲线。因此无论采用哪种上下文供给方案，都应避免把关键信息置于长上下文中部。',
        cites: 'arxiv.org · Lost in the Middle' },
      { title: 'Cubox 与 Karakeep 的收藏—整理链路差异',
        body: '两者都完成了「保存并找回」，共同止步处是「单篇内容理解」——都不做类别级知识的持续增量综合。',
        cites: 'help.cubox.pro' },
    ],
  },
  'kb-career': {
    name: '2027 秋招 · AI 产品 / Infra',
    blocks: [
      { title: 'AI 岗与传统研发岗的筛选差异',
        body: 'AI 相关岗位普遍增加一轮技术方案讨论，考察对模型能力边界、数据链路与评测方案的理解，而非只看编码能力。',
        cites: 'nowcoder.com' },
    ],
  },
};

/* ---- Judge Prompt（与 judge-prompt.md 保持一致） ----------------------- */
/* ---- CSV 工具 ---------------------------------------------------------- */
function parseCsv(text) {
  /* ★ 必须剥掉 BOM ★
     Excel / Numbers 保存 CSV 时会加 UTF-8 BOM（\uFEFF）。
     不剥的话表头首列键名变成 "\uFEFFid" 而不是 "id"，
     于是 row.id 恒为 undefined —— 日志里打印出 "undefined 错"，
     写进 predictions.csv 的 id 列也全是空。

     后果比看起来严重：id 是回溯样本的唯一线索，
     全空意味着 Bad Case 归因（评测流程第 6 步）根本没法做，
     而那是整个评测里最有价值的一步。

     标注一定是在 Excel 里做的，所以这个坑必然会踩到。 */
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = clean.split('\n').filter(l => l.trim());
  const head = splitCsvLine(lines[0]).map(h => h.trim());
  return lines.slice(1).map(l => {
    const cells = splitCsvLine(l);
    const o = {};
    head.forEach((h, i) => { o[h] = (cells[i] || '').trim(); });
    return o;
  });
}
function splitCsvLine(line) {
  const out = []; let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ; }
    else if (ch === ',' && !inQ) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
function toCsv(rows, cols) {
  const esc = v => {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n') + '\n';
}

/* ---- 抓取与切块 --------------------------------------------------------
   缓存键带上切块版本号：切块规则一改，旧缓存里的 chunks 就是过期的段落编号，
   直接复用会让 evidence_chunk_id 对不上正文。带版本号后规则变更自动失效。 */
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};

async function fetchChunks(url) {
  const cacheKey = `${CHUNK_VERSION}::${url}`;
  if (cache[cacheKey]) return cache[cacheKey];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, {
      signal: ctl.signal, redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36' },
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const dom = new JSDOM(await res.text(), { url });
    const art = new Readability(dom.window.document).parse();
    if (!art) throw new Error('正文抽取失败');
    /* 切块走 chunking.mjs（单一来源）。
       v1 曾在这里就地按空行切段并硬截断到 900 字符，实测导致长文只保留 5%，
       连 arxiv abstract 里「over 80% agreement」这种核心论断都被截掉。详见 chunking.mjs 文件头。 */
    const result = {
      title: (art.title || '').trim(),
      chunks: chunkText(art.textContent || ''),
    };
    cache[cacheKey] = result;
    writeFileSync(CACHE, JSON.stringify(cache, null, 1));
    return result;
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

/* ---- 调 LLM ------------------------------------------------------------ */
async function judge(kbId, card) {
  const kb = BASELINE_KB[kbId];
  if (!kb) throw new Error('未知知识库：' + kbId);

  /* Prompt 拼装走 judge-prompt.mjs，保证与产品逐字一致 */
  const user = buildUserPrompt(kb, card);

  const res = await fetch(BASE_URL + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + API_KEY },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: user }],
      temperature: 0,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error('API ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content || '';
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error('JSON 解析失败：' + raw.slice(0, 120)); }
  return { parsed, usage: data.usage || {} };
}

/* ---- 主流程 ------------------------------------------------------------ */
const rows = parseCsv(readFileSync(DATASET, 'utf8'));
const todo = rows.filter(r => r.url && r.expected_label).slice(0, LIMIT);

if (!todo.length) {
  console.error('dataset.csv 里没有同时填了 url 与 expected_label 的行。');
  console.error('请先完成人工标注（见 labeling-guide.md）。');
  process.exit(1);
}

const prev = (RESUME && existsSync(OUTPUT)) ? parseCsv(readFileSync(OUTPUT, 'utf8')) : [];
const doneIds = new Set(prev.map(r => r.id));

console.log(`跑批 ${todo.length} 条  模型 ${MODEL}  切块 ${CHUNK_VERSION}  判定 ${JUDGE_PROMPT_VERSION}\n`);
const results = [...prev];
let tokens = 0;

for (const [i, row] of todo.entries()) {
  if (doneIds.has(row.id)) { console.log(`[${i + 1}/${todo.length}] ${row.id} 跳过（已有结果）`); continue; }

  const rec = { id: row.id, url: row.url, target_kb: row.target_kb, expected: row.expected_label, difficulty: row.difficulty };
  try {
    const site = new URL(row.url).hostname.replace(/^www\./, '');
    const doc = await fetchChunks(row.url);
    const { parsed, usage } = await judge(row.target_kb, { ...doc, site });
    tokens += usage.total_tokens || 0;

    rec.predicted = parsed.type || '';
    rec.related_block_index = parsed.related_block_index ?? '';
    rec.evidence_chunk_id = parsed.evidence_chunk_id ?? '';
    rec.evidence_quote = (parsed.evidence_quote || '').slice(0, 200);
    rec.reason = (parsed.reason || '').slice(0, 300);
    rec.confidence = parsed.confidence ?? '';
    // 自动校验：引用片段是否真的出现在正文里（抑制幻觉的程序化检查）
    const allText = doc.chunks.map(c => c.text).join(' ');
    const q = (parsed.evidence_quote || '').slice(0, 40);
    rec.quote_verified = q && allText.includes(q) ? 'yes' : 'no';
    rec.error = '';
    const hit = rec.predicted === rec.expected ? '对' : '错';
    console.log(`[${i + 1}/${todo.length}] ${row.id} ${hit}  期望 ${rec.expected} / 实际 ${rec.predicted}  引用可验证 ${rec.quote_verified}`);
  } catch (e) {
    rec.predicted = ''; rec.error = String(e.message || e).slice(0, 160);
    console.log(`[${i + 1}/${todo.length}] ${row.id} 失败  ${rec.error}`);
  }
  results.push(rec);
  writeFileSync(OUTPUT, toCsv(results, ['id','url','target_kb','expected','predicted','difficulty','related_block_index','evidence_chunk_id','evidence_quote','quote_verified','reason','confidence','error']));
  await new Promise(r => setTimeout(r, 600));   // 简单限速
}

const valid = results.filter(r => r.predicted);
const correct = valid.filter(r => r.predicted === r.expected).length;
console.log(`\n完成。有效 ${valid.length} 条，命中 ${correct} 条，准确率 ${valid.length ? (correct / valid.length * 100).toFixed(1) : 0}%`);
console.log(`累计 token：${tokens}`);
console.log(`结果已写入 ${OUTPUT}\n下一步：node score.mjs`);
