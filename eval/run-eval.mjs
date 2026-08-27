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

const DIR = dirname(fileURLToPath(import.meta.url));
const DATASET = join(DIR, 'dataset.csv');
const OUTPUT = join(DIR, 'predictions.csv');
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
const SYSTEM_PROMPT = `你是一个知识库增量整理助手。你的任务是判断一篇新文章对某个已有知识库产生什么影响。

你必须从以下五类中选择恰好一个，按顺序检查，第一个命中的即为结论：

1. IGNORE —— 正文无可提炼的知识点，或与目标类别无关。
   典型：产品营销页、纯导航或索引页、招聘广告、只报道事件而不解释原理的快讯、内容主体在视频或图片中而正文仅有一两句话。

2. DUPLICATE —— 正文的核心结论与知识库中某条既有结论实质相同，只是表述不同。
   判断方法：把正文结论和既有结论各压缩成一句话，若两句话在做同一个断言，即为 DUPLICATE。
   注意：仅重复既有结论算 DUPLICATE；重复之后又补充了条件或证据，则属于 ENRICH。

3. CONFLICT —— 正文的结论与某条既有结论矛盾，且两者都有依据，不是简单的对错问题。
   必须同时满足：（a）新结论否定或限制了既有结论的成立；（b）两侧都有依据，而非一方明显错误或已过时。
   反例（都不是 CONFLICT）：只加限制条件没否定 → ENRICH；新结论明显错误或过时 → IGNORE；讨论的不是同一件事 → ADD。
   自查：若要把两条都写进知识库，是否需要额外说明「各自在什么条件下成立」？需要则 CONFLICT，不需要则 ENRICH。

4. ENRICH —— 正文补充了某条既有结论的适用条件、例子或证据，但不改变该结论本身。
   三种形态：加条件、加具体例子、加数据证据。
   自查：这个结论能否脱离既有结论独立成立？能独立成立则 ADD，必须依附才有意义则 ENRICH。
   若正文同时包含独立新结论和依附性补充，按更重的判，即判 ADD。

5. ADD —— 前四类都不命中。正文提出了知识库中不存在的独立结论。

硬性要求：
- 必须引用正文中的具体片段作为判定依据。没有依据的判定视为无效。
- 判定为 DUPLICATE、CONFLICT、ENRICH 时，必须指明是与哪一条既有知识发生关系。
- 若正文证据不足以支撑任何判定，返回 IGNORE 并在 reason 中说明「证据不足」。
- 不要为了给出结论而推断正文没有明确表达的内容。
- 严格按给定 JSON 格式输出，不要输出任何额外文字。

输出 JSON 格式：
{"type":"ADD|ENRICH|CONFLICT|DUPLICATE|IGNORE","related_block_index":整数或null,"evidence_chunk_id":"段落编号字符串或null","evidence_quote":"正文原文片段，不要改写","reason":"一到两句话说明触发了哪条判定规则","confidence":0到1的数字}`;

/* ---- CSV 工具 ---------------------------------------------------------- */
function parseCsv(text) {
  const lines = text.split('\n').filter(l => l.trim());
  const head = splitCsvLine(lines[0]);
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

/* ---- 抓取与切块 -------------------------------------------------------- */
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};

async function fetchChunks(url) {
  if (cache[url]) return cache[url];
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
    // 按段落切块，过滤过短段落
    const paras = (art.textContent || '').split(/\n\s*\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s.length > 40);
    const result = { title: (art.title || '').trim(), chunks: paras.slice(0, 40).map((t, i) => ({ id: String(i + 1), text: t.slice(0, 900) })) };
    cache[url] = result;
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

  const blocksText = kb.blocks.map((b, i) =>
    `[${i}] ${b.title}\n${b.body}\n（来源：${b.cites}）`).join('\n\n');
  const chunksText = card.chunks.map(c => `[¶${c.id}] ${c.text}`).join('\n\n');

  const user = `## 目标知识库：${kb.name}

### 该知识库已有的知识条目

${blocksText}

### 待判定的新文章

标题：${card.title}
来源站点：${card.site}

正文（已按段落编号）：
${chunksText}

---

请判断这篇文章对上述知识库的影响，按 System Prompt 中的五类顺序检查后给出结论。`;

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

console.log(`跑批 ${todo.length} 条  模型 ${MODEL}\n`);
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
