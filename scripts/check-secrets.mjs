#!/usr/bin/env node
/**
 * 密钥泄漏扫描
 * ===========================================================================
 *   npm run check:secrets
 *
 * 在 push 到 GitHub 之前跑一遍。它检查的是「git 会真正上传的内容」——
 * 即已跟踪文件 + 待提交的暂存内容，而不是工作区里的所有文件。
 * 这个区别很重要：.env 在工作区里当然有 key，但它被 gitignore 了，
 * 不该报警；真正危险的是不小心 git add 了它、或者把 key 粘进了源码。
 *
 * 三类检查：
 *   1. 敏感文件是否被 git 跟踪（.env 及其变体）
 *   2. 已跟踪文件的内容里是否含密钥形态的字符串
 *   3. git 历史里是否曾经提交过敏感文件（历史里的东西 push 后就洗不掉了）
 */

import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const C = {
  g: (t) => `\x1b[32m${t}\x1b[0m`,
  r: (t) => `\x1b[31m${t}\x1b[0m`,
  a: (t) => `\x1b[33m${t}\x1b[0m`,
  d: (t) => `\x1b[2m${t}\x1b[0m`,
  b: (t) => `\x1b[1m${t}\x1b[0m`,
};

function sh(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    return '';
  }
}

/* ---- 密钥形态 ------------------------------------------------------------
   与 src/lib/redact.ts 的模式保持一致的思路：宁可误报也不漏报。
   误报的代价是看一眼确认，漏报的代价是密钥进了公开仓库。 */
const PATTERNS = [
  { name: 'OpenAI/DeepSeek 风格密钥', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'Anthropic 密钥', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'GitHub Token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: 'Slack Token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: '私钥文件头', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  {
    name: '连接串中的明文密码',
    /* 变量插值（${POSTGRES_PASSWORD} 之类）不在这里处理 ——
       扫描前会统一把 ${...} 替换成占位符，见下方读取文件处的说明。 */
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:/@\s]+:(?!(?:password|pass|klipp|postgres|xxx|yyy|changeme|\*+|<[^>]*>))[^@\s]{6,}@/i,
  },
];

/** 这些文件即使命中也不算问题 —— 它们本来就在讲密钥长什么样 */
const ALLOWLIST = [
  'scripts/check-secrets.mjs',
  'src/lib/redact.ts',
  'tests/redact.test.ts',
  '.env.example',
];

/** 绝不允许被 git 跟踪的文件 */
const FORBIDDEN_FILES = [
  '.env',
  '.env.local',
  '.env.production',
  '.env.production.local',
  '.env.development.local',
  '.env.test.local',
];

let problems = 0;
let warnings = 0;

console.log(C.b('\nKlipp 密钥泄漏扫描\n'));

/* ---- 1. 敏感文件是否被跟踪 ---------------------------------------------- */
console.log(C.b('1. 敏感文件是否被 git 跟踪'));
for (const f of FORBIDDEN_FILES) {
  const tracked = sh(`git ls-files --error-unmatch "${f}" 2>/dev/null`).trim();
  if (tracked) {
    console.log(`   ${C.r('✗ 危险')} ${f} 已被 git 跟踪，会被上传`);
    console.log(C.d(`     修复：git rm --cached ${f}`));
    problems += 1;
  }
}
// 顺带确认 .gitignore 确实覆盖了它们
for (const f of FORBIDDEN_FILES) {
  if (!existsSync(f)) continue;
  const ignored = sh(`git check-ignore "${f}"`).trim();
  if (!ignored) {
    console.log(`   ${C.r('✗ 危险')} ${f} 存在但未被 .gitignore 忽略`);
    problems += 1;
  }
}
if (problems === 0) console.log(`   ${C.g('✓')} 无敏感文件被跟踪，.gitignore 覆盖正常`);

/* ---- 2. 已跟踪文件的内容 ------------------------------------------------ */
console.log(C.b('\n2. 已跟踪文件的内容'));
const tracked = sh('git ls-files').split('\n').filter(Boolean);
let contentHits = 0;

for (const file of tracked) {
  if (ALLOWLIST.includes(file)) continue;
  // 跳过二进制与超大文件
  if (/\.(woff2?|ttf|otf|png|jpe?g|gif|webp|ico|pdf|zip|gz)$/i.test(file)) continue;

  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (text.length > 2_000_000) continue;

  /* ★ 匹配前先把 ${...} 变量插值整体替换成占位符 ★
     动机：docker-compose.yml 里
         postgresql://${POSTGRES_USER:-klipp}:${POSTGRES_PASSWORD}@db:5432/...
     是唯一正确的写法（密码来自 .env，仓库里没有它），但会被误报成明文密码。

     误报的原因比它看起来的更微妙：
     ${POSTGRES_USER:-klipp} 里含冒号，「连接串中的明文密码」规则用
     [^:/@\s]+ 匹配用户名时会在 :- 处截断，于是把 -klipp} 当成了密码。
     只往白名单里加词治不了根 —— 插值的默认值可以是任意内容。

     整体替换掉插值最干净：无论里面有没有冒号、默认值多复杂，
     都不会被切成假的「用户名:密码」。同时真密码是字面量、不含 ${}，
     一样会被抓到（已用四组样例验证：真密码拦截、插值与占位词放过）。

     行号仍然准确：占位符 VAR 不含换行，替换不改变行数。 */
  const scanText = text.replace(/\$\{[^}]*\}/g, 'VAR');

  for (const { name, re } of PATTERNS) {
    const m = re.exec(scanText);
    if (!m) continue;
    const lineNo = scanText.slice(0, m.index).split('\n').length;
    const preview = m[0].slice(0, 12);
    console.log(`   ${C.r('✗ 命中')} ${file}:${lineNo}  ${name}`);
    console.log(C.d(`     片段：${preview}…（已截断，不完整输出）`));
    contentHits += 1;
    problems += 1;
  }
}
if (contentHits === 0) console.log(`   ${C.g('✓')} 已跟踪的 ${tracked.length} 个文件中未发现密钥形态字符串`);

/* ---- 3. git 历史 -------------------------------------------------------- */
console.log(C.b('\n3. git 历史'));
let historyHits = 0;
for (const f of FORBIDDEN_FILES) {
  const log = sh(`git log --all --oneline -- "${f}"`).trim();
  if (log) {
    console.log(`   ${C.r('✗ 危险')} ${f} 曾出现在提交历史中`);
    console.log(C.d('     历史中的内容 push 后无法通过删除文件消除，需要重写历史或轮换密钥'));
    console.log(C.d(`     涉及提交：\n${log.split('\n').slice(0, 3).map((l) => '       ' + l).join('\n')}`));
    historyHits += 1;
    problems += 1;
  }
}
if (historyHits === 0) console.log(`   ${C.g('✓')} 提交历史中无敏感文件`);

/* ---- 4. 暂存区 ---------------------------------------------------------- */
console.log(C.b('\n4. 暂存区（即将提交的内容）'));
const staged = sh('git diff --cached --name-only').split('\n').filter(Boolean);
if (staged.length === 0) {
  console.log(C.d('   暂存区为空'));
} else {
  let stagedHits = 0;
  for (const f of staged) {
    if (FORBIDDEN_FILES.includes(f)) {
      console.log(`   ${C.r('✗ 危险')} ${f} 已在暂存区`);
      stagedHits += 1;
      problems += 1;
    }
  }
  if (stagedHits === 0) console.log(`   ${C.g('✓')} 暂存的 ${staged.length} 个文件中无敏感文件`);
}

/* ---- 结论 --------------------------------------------------------------- */
console.log('');
if (problems > 0) {
  console.log(C.r(C.b(`发现 ${problems} 个问题，请修复后再 push。\n`)));
  process.exit(1);
}
console.log(C.g(C.b('全部通过，可以安全 push。\n')));
if (warnings > 0) process.exit(0);
