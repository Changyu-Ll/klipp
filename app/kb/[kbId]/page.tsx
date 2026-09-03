import Link from 'next/link';
import { notFound } from 'next/navigation';

import { KbToc } from '@/components/KbToc';
import { relativeTime } from '@/lib/format';
import { SECTIONS, getKnowledgeBase, type KbBlock } from '@/queries/knowledge-base';

/**
 * 类别知识库全页（S6）
 * ---------------------------------------------------------------------------
 * ★ 六段结构，缺一段都不算完成 ★
 *   1 类别概览 · 2 核心知识 · 3 方法与实践 · 4 案例与证据
 *   5 分歧与待验证 · 6 最近更新
 *
 * ★ 第 5 段不折叠 ★
 * 「分歧与待验证」是产品诚实度的门面 —— 系统承认自己没能力裁定的地方，
 * 必须和已确定的知识摆在同一层级。折叠起来就等于藏起来。
 *
 * ★ 每个知识块都带来源 ★
 * 没有来源的知识块在这一页上是不可接受的，因为整个产品的立足点是
 * 「每条结论可核验」。来源卡片被删除时显示「来源已删除」而不是隐藏引用。
 */

export const dynamic = 'force-dynamic';

export default async function KbPage({ params }: { params: Promise<{ kbId: string }> }) {
  const { kbId } = await params;
  const kb = await getKnowledgeBase(kbId);
  if (!kb) notFound();

  const openDisputes = kb.disputes.filter((d) => d.status === 'open');

  const tocItems = [
    { id: 's-overview', label: '类别概览', count: null },
    { id: 's-core', label: '核心知识', count: kb.counts.core },
    { id: 's-method', label: '方法与实践', count: kb.counts.method },
    { id: 's-case', label: '案例与证据', count: kb.counts.case },
    { id: 's-dispute', label: '分歧与待验证', count: kb.disputes.length },
    { id: 's-recent', label: '最近更新', count: null },
  ];

  const sectionIds: Record<string, string> = {
    核心知识: 's-core',
    方法与实践: 's-method',
    案例与证据: 's-case',
  };

  return (
    <>
      <header className="topbar">
        <Link className="topbar__back" href="/kb">
          <BackIcon />
          返回知识库列表
        </Link>
        <span className="topbar__crumb">知识库 / {kb.name}</span>
        <div className="topbar__spacer" />
        <Link className="btn btn--secondary btn--sm" href={`/kb/${kb.id}/versions`}>
          版本历史
        </Link>
      </header>

      <div className="page" id="main">
        {/* ---------- 锚点导航 ---------- */}
        <nav className="toc" aria-label="章节导航">
          <span className="klipp-label toc__label">本页结构</span>
          <KbToc items={tocItems} />

          <div className="toc__meta">
            <div className="toc__row">
              <span className="toc__row-k">知识条目</span>
              <span className="klipp-num">{kb.counts.items}</span>
            </div>
            <div className="toc__row">
              <span className="toc__row-k">来源卡片</span>
              <span className="klipp-num">{kb.counts.sourceCards}</span>
            </div>
            <div className="toc__row">
              <span className="toc__row-k">引用覆盖率</span>
              <span className="klipp-num">{kb.counts.citationCoverage}%</span>
            </div>
            <div className="toc__row">
              <span className="toc__row-k">待裁定</span>
              <span className="klipp-num">{kb.counts.disputes}</span>
            </div>
            {kb.archivedCount > 0 ? (
              <div className="toc__row">
                <span className="toc__row-k">已归档</span>
                <span className="klipp-num">{kb.archivedCount}</span>
              </div>
            ) : null}
          </div>

          {openDisputes.length > 0 ? (
            <div className="toc__acts">
              <Link className="btn btn--secondary btn--sm" href={`/disputes/${openDisputes[0]!.id}`}>
                处理待裁定 {openDisputes.length} 项
              </Link>
            </div>
          ) : null}
        </nav>

        {/* ---------- 文档主体 ---------- */}
        <main className="klipp-col-editorial is-fullpage doc" aria-label="知识库正文">
          <header className="doc__head">
            <div className="doc__titlerow">
              <h1 className="e-h1">{kb.name}</h1>
              <span className="klipp-label">v{kb.versionNumber}</span>
            </div>
            <div className="doc__metarow">
              <span className="e-meta">
                最后更新 {relativeTime(kb.updatedAt)}
                {kb.triggeredByTitle ? ` · 由「${kb.triggeredByTitle}」触发` : ''}
                {kb.changeSummary ? ` · ${kb.changeSummary}` : ''}
              </span>
            </div>
          </header>

          {/* ===== 1 类别概览 ===== */}
          <section id="s-overview">
            <h2 className="e-h2">类别概览</h2>
            {kb.overview ? (
              kb.overview.split('\n').filter(Boolean).map((para, i) => (
                <p className="e-body" key={i}>
                  {para}
                </p>
              ))
            ) : (
              /* 没有概览时如实说明，不编一段假的 */
              <p className="e-body">
                这个类别还没有概览。概览会在知识条目积累到一定数量后生成 —— 目前有{' '}
                <span className="klipp-num">{kb.counts.items}</span> 条知识、
                <span className="klipp-num">{kb.counts.sourceCards}</span> 张来源卡片。
              </p>
            )}
            {kb.counts.disputes > 0 ? (
              <p className="e-body">
                当前存在 <span className="klipp-num">{kb.counts.disputes}</span>{' '}
                项未裁定分歧，记录在「分歧与待验证」区，未被自动合并进核心知识。
              </p>
            ) : null}
          </section>

          {/* ===== 2-4 三个知识分区 ===== */}
          {SECTIONS.map((section) => (
            <section id={sectionIds[section]} key={section}>
              <h2 className="e-h2">{section}</h2>
              {kb.bySection[section].length === 0 ? (
                <p className="e-body e-body--muted">
                  这一区还没有条目。新收藏被判定为「{section}」类的知识时会出现在这里。
                </p>
              ) : (
                kb.bySection[section].map((block) => <KBlock block={block} key={block.blockKey} />)
              )}
            </section>
          ))}

          {/* ===== 5 分歧与待验证（不折叠）===== */}
          <section id="s-dispute">
            <h2 className="e-h2">分歧与待验证</h2>
            <p className="e-body">
              此区内容不会被自动合并进核心知识。分歧保留在此直到人工裁定，不会自动消失。
            </p>

            {kb.disputes.length === 0 ? (
              <p className="e-body e-body--muted">
                当前没有分歧。当新收藏的结论与既有结论矛盾、且两侧都有依据时，系统会把它登记在这里等待你裁定。
              </p>
            ) : (
              kb.disputes.map((d) => (
                <div className="dispute" key={d.id}>
                  <div className="dispute__head">
                    <span
                      className={`chip ${d.status === 'open' ? 'chip--conflict' : 'chip--silent'}`}
                    >
                      {d.status === 'open' ? '待裁定' : '已裁定：保留旧结论'}
                    </span>
                    <span className="dispute__topic">{d.topic}</span>
                  </div>

                  {/* 双向并列，两侧等宽 */}
                  <div className="dispute__cols">
                    <div className="dispute__col">
                      <div className="dispute__side">
                        <span className="klipp-label">{d.oldLabel}</span>
                        <span className="e-meta">既有结论</span>
                      </div>
                      <p className="e-body">{d.oldBody}</p>
                      {d.oldQuote ? <blockquote className="e-quote">{d.oldQuote}</blockquote> : null}
                      {d.oldSourceLabel ? (
                        <span className="srcpill">{d.oldSourceLabel}</span>
                      ) : null}
                    </div>

                    <div className="dispute__vline" role="presentation" />

                    <div className="dispute__col">
                      <div className="dispute__side">
                        <span className="klipp-label">{d.newLabel}</span>
                        <span className="e-meta">
                          {d.status === 'open' ? relativeTime(d.createdAt) : '未采纳'}
                        </span>
                      </div>
                      <p className="e-body">{d.newBody}</p>
                      {d.newQuote ? <blockquote className="e-quote">{d.newQuote}</blockquote> : null}
                      {d.newSourceLabel ? (
                        <span className="srcpill">{d.newSourceLabel}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="dispute__foot">
                    <p className="e-body" style={{ marginBlockEnd: 0 }}>
                      <strong>为什么这是真冲突而非误判：</strong>
                      {d.why}
                    </p>
                    <div className="dispute__cta">
                      <Link className="btn btn--primary btn--sm" href={`/disputes/${d.id}`}>
                        {d.status === 'open' ? '进入裁定' : '查看裁定记录'}
                      </Link>
                      {d.status === 'open' ? (
                        <span className="e-meta">推荐出口：{d.recommendedExit}</span>
                      ) : (
                        <span className="e-meta">
                          已于 {d.resolvedAt ? relativeTime(d.resolvedAt) : ''}裁定，新证据保留备查
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </section>

          {/* ===== 6 最近更新 ===== */}
          <section id="s-recent">
            <h2 className="e-h2">最近更新</h2>

            {kb.feed.length === 0 ? (
              <p className="e-body e-body--muted">还没有更新记录。</p>
            ) : (
              kb.feed.map((f) => (
                <div className="upd" key={f.id}>
                  <span className={`chip chip--${chipClass(f.type)}`}>{f.type}</span>
                  <div className="upd__body">
                    <p className="e-body upd__text">{f.text}</p>
                    <span className="e-meta">
                      {f.citeLabel ? `来源：${f.citeLabel}` : ''}
                      {f.kbVersionNumber ? ` · v${f.kbVersionNumber}` : ''}
                      {f.resolved && f.resolutionLabel ? ` · 已裁定：${f.resolutionLabel}` : ''}
                    </span>
                  </div>
                  <span className="upd__time">{relativeTime(f.createdAt)}</span>
                </div>
              ))
            )}

            {/* 静默日志：可见度与「是否需要人的判断」成正比，所以用最弱层级 */}
            {kb.silent.length > 0 ? (
              <div className="silentlog">
                <span className="klipp-label silentlog__label">
                  静默处理（未改动知识库，仅记录）
                </span>
                {kb.silent.map((s) => (
                  <div className="silentlog__row" key={s.id}>
                    <span className="silentlog__type">{s.type}</span>
                    <span className="silentlog__reason">{s.reason}</span>
                    <span className="silentlog__time">{relativeTime(s.createdAt)}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        </main>
      </div>
    </>
  );
}

function chipClass(type: string): string {
  switch (type) {
    case 'ADD':
      return 'add';
    case 'ENRICH':
      return 'enrich';
    case 'CONFLICT':
      return 'conflict';
    default:
      return 'silent';
  }
}

function KBlock({ block }: { block: KbBlock }) {
  const badge =
    block.changedInLatest && block.changeType === 'ADD'
      ? { cls: 'chip--add', text: '本次新增' }
      : block.changedInLatest && block.changeType === 'ENRICH'
        ? { cls: 'chip--enrich', text: '本次补充' }
        : block.changedInLatest && block.changeType === 'REVISED'
          ? { cls: 'chip--conflict', text: '本次修订' }
          : null;

  const blockCls = [
    'kblock',
    block.changedInLatest && block.changeType === 'ADD' ? 'block--added' : '',
    block.changedInLatest && block.changeType === 'ENRICH' ? 'block--enriched' : '',
    block.changedInLatest && block.changeType === 'REVISED' ? 'block--revised' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article className={blockCls}>
      <div className="kblock__head">
        <h3 className="e-h3">{block.title}</h3>
        {badge ? <span className={`chip ${badge.cls}`}>{badge.text}</span> : null}
        {block.userLocked ? (
          <span className="chip chip--silent" title="已被你手工编辑，AI 不会覆盖">
            已锁定
          </span>
        ) : null}
      </div>

      <p className="e-body">{block.body}</p>

      {/* ENRICH 的补充内容单独用 callout —— 它是「加了适用条件」而非改写结论 */}
      {block.enrichNote ? (
        <div className="callout">
          <p className="e-body">
            <strong>补充的适用条件：</strong>
            {block.enrichNote}
          </p>
        </div>
      ) : null}

      {block.citations.length > 0 &&
      block.citations.some((c) => c.quote && c.citationLevel === 'chunk') ? (
        <blockquote className="e-quote">
          {block.citations.find((c) => c.quote && c.citationLevel === 'chunk')?.quote}
        </blockquote>
      ) : null}

      <div className="srcline">
        <span className="srcline__lbl">来源</span>
        {block.citations.length === 0 ? (
          /* 不该出现，但如果出现了必须显眼 —— 无引用的知识块违背产品地基 */
          <span className="srcpill srcpill--missing">缺少来源引用</span>
        ) : (
          block.citations.map((c, i) =>
            c.sourceDeleted || !c.cardId ? (
              <span className="srcpill srcpill--gone" key={i} title="来源卡片已被删除，引文仍保留">
                {c.sourceLabel}
                {c.sourceDeleted ? ' · 来源已删除' : ''}
              </span>
            ) : (
              <Link className="srcpill" href={`/cards/${c.cardId}`} key={i}>
                {c.sourceLabel}
              </Link>
            ),
          )
        )}
        <span className="cite">{block.citations.length} 来源</span>
      </div>
    </article>
  );
}

function BackIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M15 6l-6 6 6 6" />
    </svg>
  );
}
