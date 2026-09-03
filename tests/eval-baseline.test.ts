import { readFileSync } from 'node:fs';

import { eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { db } from '@/db';
import { knowledgeBlocks, knowledgeVersions } from '@/db/schema';

/**
 * 评测基线与种子的一致性
 * ---------------------------------------------------------------------------
 * klipp-spec.md 开篇有一条硬要求：
 *
 *   > eval/run-eval.mjs 里的 BASELINE_KB 需与种子知识库内容保持一致，
 *   > 否则评测不可复现。
 *
 * 为什么这条会被违反、且违反了还没人发现：
 * BASELINE_KB 是评测脚本里的一个字面量对象，种子是另一份数据。
 * 两者没有任何代码依赖 —— 改了一边不会让另一边报错，也不会让测试变红。
 *
 * 实际就发生过：为了让版本 diff 屏有内容可对比，种子给 kb-infra 造了 v2
 * 并新增一个知识块，BASELINE_KB 没跟着改。结果评测时模型看到的
 * 「既有知识」比真实系统少一条 —— 若某篇评测文章正好讲那个论点，
 * 模型会判 ADD（新知识），而正确答案是 DUPLICATE（库里已有）。
 * 评测分数于是偏低，且偏低的原因与模型能力无关，是评测环境本身错了。
 *
 * 这类漂移不该靠人记得同步，所以用测试锁住。
 */

const hasDb = (process.env.DATABASE_URL ?? '').trim() !== '';
const suite = hasDb ? describe : describe.skip;

interface BaselineBlock {
  title: string;
  body: string;
  cites: string;
}

type BaselineKb = Record<string, { name: string; blocks: BaselineBlock[] }>;

/**
 * 从 run-eval.mjs 里取出 BASELINE_KB。
 *
 * 用正则 + Function 求值而不是 import：run-eval.mjs 是独立可执行脚本，
 * 顶层会读环境变量、解析 CLI 参数，import 它会产生副作用。
 * 这里只需要那个纯数据字面量。
 */
function loadBaselineKb(): BaselineKb {
  const src = readFileSync('eval/run-eval.mjs', 'utf8');
  const m = src.match(/const BASELINE_KB = (\{[\s\S]*?\n\});/);
  if (!m?.[1]) throw new Error('未能在 eval/run-eval.mjs 里定位 BASELINE_KB');
  return new Function(`return ${m[1]}`)() as BaselineKb;
}

/**
 * 种子里对模型可见的知识块。
 *
 * ★ 用「每个库的最小版本号」而不是 currentVersionId ★
 *
 * 起初这里 join knowledge_bases 取 currentVersionId，单独跑能过，
 * 全量跑就随机失败 —— 因为 vitest 默认并行执行测试文件，
 * 而 dispute.test.ts 操作的正是 kb-product：它裁定冲突时会创建新版本
 * 并把 currentVersionId 指过去，于是这里读到的是一个中间态。
 *
 * BASELINE_KB 代表「评测开始时知识库里有什么」，对应的是种子建立的初始版本，
 * 本来就不该跟着运行时的版本指针跑。改成锚定 v1（种子首版）后，
 * 既表达了正确语义，也不再受其他测试的写操作影响。
 *
 * 注意 kb-infra 有 v2（种子刻意造的，让 diff 屏可对比），
 * 它的新增块也属于「评测开始时已有的知识」，所以 BASELINE_KB 里也有 ——
 * 这一条靠下面的 latestSeedVersion 处理。
 */
async function loadSeedBlocks(): Promise<Map<string, { title: string; body: string }[]>> {
  /* 种子为每个库写入的最高版本号。
     种子跑完时 kb-infra 是 v2、其余是 v1；
     运行时测试产生的更高版本不算种子内容，所以取的是「种子基线」而非 max。
     用 created_by_resolution is null 区分：种子版本没有裁定来源，
     裁定产生的版本一定带 resolution。 */
  const seedVersions = await db
    .select({
      kbId: knowledgeVersions.kbId,
      id: knowledgeVersions.id,
      versionNumber: knowledgeVersions.versionNumber,
    })
    .from(knowledgeVersions)
    .where(isNull(knowledgeVersions.createdByResolution));

  const latestSeedVersion = new Map<string, { id: string; n: number }>();
  for (const v of seedVersions) {
    const cur = latestSeedVersion.get(v.kbId);
    if (!cur || v.versionNumber > cur.n) {
      latestSeedVersion.set(v.kbId, { id: v.id, n: v.versionNumber });
    }
  }

  const rows = await db
    .select({
      kbId: knowledgeBlocks.kbId,
      versionId: knowledgeBlocks.versionId,
      title: knowledgeBlocks.title,
      body: knowledgeBlocks.body,
    })
    .from(knowledgeBlocks)
    .where(eq(knowledgeBlocks.archived, false));

  const byKb = new Map<string, { title: string; body: string }[]>();
  for (const r of rows) {
    if (latestSeedVersion.get(r.kbId)?.id !== r.versionId) continue;
    const list = byKb.get(r.kbId) ?? [];
    list.push({ title: r.title, body: r.body });
    byKb.set(r.kbId, list);
  }
  return byKb;
}

suite('评测基线与种子一致性', () => {
  it('覆盖的知识库集合一致', async () => {
    const baseline = loadBaselineKb();
    const seed = await loadSeedBlocks();

    expect(seed.size, '需要先跑 npm run db:seed').toBeGreaterThan(0);
    expect(Object.keys(baseline).sort()).toEqual([...seed.keys()].sort());
  });

  it('每个知识库的知识块标题逐条一致', async () => {
    const baseline = loadBaselineKb();
    const seed = await loadSeedBlocks();

    for (const [kbId, cfg] of Object.entries(baseline)) {
      const seedTitles = (seed.get(kbId) ?? []).map((b) => b.title).sort();
      const baseTitles = cfg.blocks.map((b) => b.title).sort();

      // 逐条比而不是只比条数：改标题同样会让评测的「既有知识」失真
      expect(baseTitles, `${kbId} 的 BASELINE_KB 与种子不一致`).toEqual(seedTitles);
    }
  });

  it('知识块正文一致，模型读到的依据不能有出入', async () => {
    const baseline = loadBaselineKb();
    const seed = await loadSeedBlocks();

    for (const [kbId, cfg] of Object.entries(baseline)) {
      const byTitle = new Map((seed.get(kbId) ?? []).map((b) => [b.title, b.body]));
      for (const b of cfg.blocks) {
        const actual = byTitle.get(b.title);
        expect(actual, `${kbId} / ${b.title} 在种子里不存在`).toBeDefined();
        // 正文是模型判定 DUPLICATE / CONFLICT 的直接依据，
        // 措辞不同会改变判定结果
        expect(b.body, `${kbId} / ${b.title} 正文与种子不一致`).toBe(actual);
      }
    }
  });

  it('每条基线知识都带来源标注，评测里不出现无出处的知识', async () => {
    const baseline = loadBaselineKb();
    for (const [kbId, cfg] of Object.entries(baseline)) {
      for (const b of cfg.blocks) {
        expect(b.cites?.trim(), `${kbId} / ${b.title} 缺 cites`).toBeTruthy();
      }
    }
  });
});
