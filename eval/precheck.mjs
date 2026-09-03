#!/usr/bin/env node
/**
 * 评测集候选链接预检工具
 * --------------------------------------------------------------------------
 * 用途：在把链接填进 dataset.csv 之前，先确认它能被正常抓取与解析。
 *      避免标注到一半才发现某条链接抓不到正文，白费时间。
 *
 * 用法：
 *   node precheck.mjs https://example.com/a https://example.com/b
 *   node precheck.mjs --file candidates.txt      # 每行一个 URL
 *
 * 输出：每条链接的可解析性、正文字数、标题，以及是否适合入选。
 *
 * 依赖：需要先装 @mozilla/readability 与 jsdom
 *   cd /Users/sorennali/.workbuddy/binaries/node/workspace
 *   npm install @mozilla/readability jsdom
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const MIN_WORDS = 200;      // 正文字数下限，低于此值不适合做评测样本
const TIMEOUT_MS = 15000;

/* ---- 参数解析 ---------------------------------------------------------- */
const argv = process.argv.slice(2);
let urls = [];
if (argv[0] === '--file') {
  const raw = readFileSync(argv[1], 'utf8');
  /* 剥 BOM：候选链接列表多半是从浏览器或 Excel 里复制出来存的文本文件，
     带 BOM 时第一个 URL 会变成 "\uFEFFhttps://..." —— BOM 不是空白字符，
     trim() 剥不掉，抓取会以一个看不出原因的错误失败。 */
  const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  urls = clean.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
} else {
  urls = argv.filter(Boolean);
}
if (!urls.length) {
  console.error('用法：node precheck.mjs <url...>  或  node precheck.mjs --file candidates.txt');
  process.exit(1);
}

/* ---- 依赖载入 -----------------------------------------------------------
   ★ 注意：ESM 的 import 不认 NODE_PATH 环境变量（这是 Node 的既定行为）。
   所以这里用 createRequire 显式解析，并支持通过 KLIPP_MODULES 指定模块目录。
   这样脚本放在任何位置都能找到依赖，不必把脚本挪进 node_modules 所在目录。 */
import { createRequire } from 'node:module';
import { existsSync as _exists } from 'node:fs';

let Readability, JSDOM;
{
  // 候选模块目录：环境变量 > 脚本同级 > 上级 > WorkBuddy 托管工作区
  const candidates = [
    process.env.KLIPP_MODULES,
    join(DIR, 'node_modules'),
    join(DIR, '..', 'node_modules'),
    '/Users/sorennali/.workbuddy/binaries/node/workspace/node_modules',
  ].filter(Boolean);

  let loaded = false, lastErr = '';
  for (const dir of candidates) {
    if (!_exists(dir)) continue;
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
    console.error('\n方式一：在本目录安装');
    console.error('  cd ' + DIR);
    console.error('  npm install @mozilla/readability jsdom');
    console.error('\n方式二：指定已安装的模块目录');
    console.error('  KLIPP_MODULES=/path/to/node_modules node precheck.mjs <url>');
    if (lastErr) console.error('\n最后一次错误：' + lastErr);
    process.exit(1);
  }
}

/* ---- 单条检查 ---------------------------------------------------------- */
async function check(url) {
  const out = { url, ok: false, status: 0, title: '', words: 0, reason: '' };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: {
        // 用常见 UA，避免部分站点直接拒绝
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
      },
    });
    clearTimeout(timer);
    out.status = res.status;

    if (!res.ok) { out.reason = `HTTP ${res.status}`; return out; }

    const ct = res.headers.get('content-type') || '';
    if (!/text\/html/i.test(ct)) { out.reason = `非 HTML（${ct.split(';')[0]}）`; return out; }

    const html = await res.text();
    const dom = new JSDOM(html, { url });
    const article = new Readability(dom.window.document).parse();

    if (!article) { out.reason = '正文抽取失败（Readability 返回空）'; return out; }

    out.title = (article.title || '').trim().slice(0, 60);
    // 中英混排的粗略字数：中文按字符计，英文按词计
    const text = (article.textContent || '').replace(/\s+/g, ' ').trim();
    const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/\b\w+\b/g) || []).length;
    out.words = cjk + en;

    if (out.words < MIN_WORDS) { out.reason = `正文过短（${out.words} < ${MIN_WORDS}）`; return out; }

    out.ok = true;
    return out;
  } catch (e) {
    out.reason = e.name === 'AbortError' ? '超时' : String(e.message || e).slice(0, 60);
    return out;
  }
}

/* ---- 主流程 ------------------------------------------------------------ */
console.log(`预检 ${urls.length} 条链接（正文字数下限 ${MIN_WORDS}）\n`);

const results = [];
for (const u of urls) {
  const r = await check(u);
  results.push(r);
  const mark = r.ok ? '可用' : '排除';
  const detail = r.ok ? `${r.words} 字 · ${r.title}` : r.reason;
  console.log(`${mark}  ${detail}\n      ${u}\n`);
}

const usable = results.filter(r => r.ok);
console.log('─'.repeat(60));
console.log(`可用 ${usable.length} / ${results.length} 条`);

if (usable.length) {
  console.log('\n可直接粘进 dataset.csv 的 url 列：');
  usable.forEach(r => console.log(r.url));
}

const rejected = results.filter(r => !r.ok);
if (rejected.length) {
  console.log('\n被排除的原因分布：');
  const buckets = {};
  rejected.forEach(r => { const k = r.reason.replace(/\d+/g, 'N'); buckets[k] = (buckets[k] || 0) + 1; });
  Object.entries(buckets).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${v} 条  ${k}`));
  console.log('\n注：登录墙与高反爬站点抓不到是正常的，不要为此加绕过手段。');
  console.log('    这类链接可以单独留几条，作为「解析失败路径」的测试样本。');
}
