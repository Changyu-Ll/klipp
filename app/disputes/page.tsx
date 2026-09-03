import Link from 'next/link';

import { Nav } from '@/components/Nav';
import { RESOLUTION_LABELS } from '@/services/resolve-dispute';
import { relativeTime } from '@/lib/format';
import { listDisputes } from '@/services/resolve-dispute';
import { getOwnerUserId } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 待裁定列表
 * ---------------------------------------------------------------------------
 * 未裁定的排在前面。已裁定的不隐藏 —— 用户需要能回看自己做过什么判断，
 * 也需要能撤销。
 */

export const dynamic = 'force-dynamic';

export default async function DisputesPage() {
  const userId = await getOwnerUserId();
  if (!userId) {
    return (
      <div className="app">
        <Nav active="disputes" />
        <div className="wrap" id="main">
          <h1 className="hero__topic">数据库还没有初始化</h1>
          <p className="hero__sub">请先执行 npm run db:migrate 与 npm run db:seed。</p>
        </div>
      </div>
    );
  }

  const [rows, nav] = await Promise.all([listDisputes(userId), getNavData(userId)]);
  const open = rows.filter((r) => r.status === 'open');
  const resolved = rows.filter((r) => r.status !== 'open');

  return (
    <div className="app">
      <Nav active="disputes" {...nav} />

      <div className="dispute-list" id="main">
        <div className="wrap">
          <div className="hero">
            <div className="hero__body">
              <div className="hero__eyebrow">
                <span className="klipp-label">分歧裁定</span>
              </div>
              <h1 className="hero__topic">
                {open.length > 0 ? `${open.length} 条分歧待你裁定` : '没有待裁定的分歧'}
              </h1>
              <p className="hero__sub">
                冲突不会被自动合并，也不会被后续卡片静默覆盖。每一条都需要你判断两侧各自成立的条件。
              </p>
            </div>
          </div>

          {open.length > 0 ? (
            <section className="dlist" aria-label="待裁定">
              <div className="section__head">
                <span className="klipp-label">待裁定</span>
                <div className="section__spacer" />
                <span className="u-meta klipp-num">{open.length}</span>
              </div>
              {open.map((d) => (
                <Link className="dcard" href={`/disputes/${d.id}`} key={d.id}>
                  <div className="dcard__top">
                    <span className="chip chip--conflict">需人裁定</span>
                    <span className="klipp-label">{d.kbName}</span>
                    <div className="dcard__spacer" />
                    <span className="u-meta">{relativeTime(d.createdAt)}</span>
                  </div>
                  <p className="dcard__topic">{d.topic}</p>
                  <p className="dcard__why">{d.why}</p>
                </Link>
              ))}
            </section>
          ) : null}

          {resolved.length > 0 ? (
            <section className="dlist" aria-label="已裁定">
              <div className="section__head">
                <span className="klipp-label">已裁定</span>
                <div className="section__spacer" />
                <span className="u-meta klipp-num">{resolved.length}</span>
              </div>
              {resolved.map((d) => (
                <Link className="dcard dcard--resolved" href={`/disputes/${d.id}`} key={d.id}>
                  <div className="dcard__top">
                    <span className="chip chip--silent">
                      {d.resolution ? RESOLUTION_LABELS[d.resolution] : '已裁定'}
                    </span>
                    <span className="klipp-label">{d.kbName}</span>
                    <div className="dcard__spacer" />
                    <span className="u-meta">
                      {d.resolvedAt ? relativeTime(d.resolvedAt) : ''}
                    </span>
                  </div>
                  <p className="dcard__topic">{d.topic}</p>
                </Link>
              ))}
            </section>
          ) : null}

          {rows.length === 0 ? (
            <p className="e-body" style={{ marginBlockStart: 'var(--space-6)' }}>
              还没有分歧。当新收藏的结论与知识库中某条既有结论矛盾、且两侧都有依据时，系统会在这里登记一条待裁定项。
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
