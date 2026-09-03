import { CardItem } from '@/components/CardItem';
import { ChangeFeed } from '@/components/ChangeFeed';
import { KbList } from '@/components/KbList';
import { Nav } from '@/components/Nav';
import { InputBar } from '@/components/InputBar';
import { getOwnerUserId, getWorkbenchData } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 双栏主工作台（S1）
 * ---------------------------------------------------------------------------
 * 双学派并置是本产品唯一的结构性识别点，实现上靠三件事：
 *
 *   左栏 .klipp-col-utility  只用 --type-l-*，行盒 13 × 1.45 = 18.85px，内边距 16px
 *   右栏 .klipp-col-editorial 只用 --type-r-*，行盒 16 × 1.76 = 28.16px，内边距 32px
 *   中间 .klipp-divider      独立的 1px 网格轨道，贯穿全高
 *
 * 行盒比值 1.49 是「缩到 25% 或高斯模糊后仍能分辨左右两种材质」这条
 * 验收判据的物理依据。左右栏令牌禁止交叉使用。
 */

// 数据每次请求都要新鲜的 —— 知识库计数是派生值，缓存会让它显示过期数字
export const dynamic = 'force-dynamic';

export default async function WorkbenchPage() {
  const userId = await getOwnerUserId();

  if (!userId) {
    return <EmptyDatabaseNotice />;
  }

  const data = await getWorkbenchData(userId);
  const nav = await getNavData(userId);

  // 最近一张已完成卡片，用于变更流标题的「来自「…」」
  const latestDone = data.cards.find((c) => c.stage === 'done');

  return (
    <div className="app">
      <Nav active="workbench" {...nav} />

      <div className="klipp-shell">
        {/* ============ 左栏 · 卡片流（输入侧，为「扫」设计） ============ */}
        <main className="klipp-col-utility" id="main" aria-label="收件箱">
          {/* ★ v2 新增标题区 ★
              v1 的左栏直接从输入框开始，页面没有主标题 ——
              打开时不知道这是什么产品，也看不到「知识库长了多少」这个
              最能说明产品价值的数字。这两件事都该在首屏。 */}
          <header className="hd">
            <div className="hd__eyebrow">
              <span className="pill-stat">
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.6}
                  strokeLinecap="round"
                  aria-hidden
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
                本周新增 <span className="klipp-num">{data.weeklyAddedCount}</span> 条知识
              </span>
            </div>
            <h1 className="hd__h1">让每个链接把知识库补得更完整</h1>
            <p className="hd__sub">
              粘贴链接，系统会判断它对哪个知识库是新增、补充、冲突还是重复 —— 而不是又多一条待读。
            </p>
          </header>

          <InputBar todayCount={data.todayCount} />

          {/* 关键指标一行。不做成卡片 —— 会和下面的内容卡片抢层级 */}
          <div className="kpirow">
            <div className="kpi">
              <span className="kpi__n">{data.cards.length}</span>
              <span className="kpi__k">收件箱</span>
            </div>
            <div className="kpi">
              <span className={`kpi__n${data.needsAttentionCount > 0 ? ' is-warn' : ''}`}>
                {data.needsAttentionCount}
              </span>
              <span className="kpi__k">待我处理</span>
            </div>
            <div className="kpi">
              <span className="kpi__n">{data.totalItemCount}</span>
              <span className="kpi__k">知识条目</span>
            </div>
            <div className="kpi">
              <span className="kpi__n">{nav.kbCount}</span>
              <span className="kpi__k">知识库</span>
            </div>
          </div>

          <div className="listbar">
            <div className="listbar__tabs">
              <button className="listbar__tab is-active" type="button">
                全部
              </button>
              <button className="listbar__tab" type="button">
                处理中 <span className="klipp-num">{data.processingCount}</span>
              </button>
              <button className="listbar__tab" type="button">
                待我处理 <span className="klipp-num">{data.needsAttentionCount}</span>
              </button>
            </div>
            <div className="listbar__spacer" />
            {/* 文案必须跟排序一致 —— 排序改成「待处理优先」后
                还写「最近保存优先」就是在骗用户 */}
            <span className="u-meta">待我处理优先</span>
          </div>

          {data.cards.length === 0 ? (
            <p className="cards__empty">
              还没有卡片。在上方粘贴一个链接，它会被抓取、分析，并真实写入对应类别的知识库。
            </p>
          ) : (
            <ul className="cards">
              {data.cards.map((card) => (
                <CardItem card={card} key={card.id} />
              ))}
            </ul>
          )}
        </main>

        {/* 栏间分割线：独立 1px 网格轨道，不用间隙 + 双容器 */}
        <div className="klipp-divider" role="presentation" />

        {/* ============ 右栏 · 知识库动态（产出侧，为「读」设计） ============ */}
        <aside className="klipp-col-editorial" aria-label="知识库动态">
          <header className="pane__head">
            <div className="pane__title">
              <h1 className="e-h1">知识库动态</h1>
            </div>
            <p className="e-meta">
              {data.kbs.length} 个知识库 · 共 <span className="klipp-num">{data.totalItemCount}</span>{' '}
              条知识 · 本周新增 <span className="klipp-num">{data.weeklyAddedCount}</span> 条
            </p>
          </header>

          <div className="pane__scroll">
            <ChangeFeed
              items={data.changeFeed}
              silentLogs={data.silentLogs}
              sourceLabel={latestDone ? `来自「${truncate(latestDone.title, 22)}」` : null}
            />
            <KbList kbs={data.kbs} />
          </div>
        </aside>

        {/* L1 连线层：pointer-events:none，连线期间输入框保持可用。阶段 4 接通。 */}
        <svg className="l1-layer" aria-hidden />
      </div>
    </div>
  );
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/**
 * 数据库里还没有用户 —— 说明迁移或种子没跑。
 * 明确告诉用户下一步做什么，而不是渲染一个空壳让人猜。
 */
function EmptyDatabaseNotice() {
  return (
    <div className="app">
      <Nav active="workbench" />
      <div className="klipp-shell">
        <main className="klipp-col-utility" id="main">
          <h1 className="u-title" style={{ marginBlockEnd: 'var(--space-3)' }}>
            数据库里还没有数据
          </h1>
          <p style={{ marginBlockEnd: 'var(--space-3)' }}>请依次执行：</p>
          <ol style={{ display: 'grid', gap: 'var(--space-2)' }}>
            <li>
              <code className="klipp-num">docker compose -f docker-compose.dev.yml up -d</code>
            </li>
            <li>
              <code className="klipp-num">npm run db:migrate</code>
            </li>
            <li>
              <code className="klipp-num">npm run db:seed</code>
            </li>
          </ol>
        </main>
        <div className="klipp-divider" role="presentation" />
        <aside className="klipp-col-editorial" aria-label="知识库动态">
          <h2 className="e-h1">知识库动态</h2>
          <p className="e-body">种子数据写入后，这里会显示 4 个类别知识库与它们的变更流。</p>
        </aside>
      </div>
    </div>
  );
}
