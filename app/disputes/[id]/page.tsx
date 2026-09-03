import Link from 'next/link';
import { notFound } from 'next/navigation';

import { DisputeExits } from '@/components/DisputeExits';
import { QuoteFold } from '@/components/QuoteFold';
import { relativeTime } from '@/lib/format';
import { getDispute, type DisputeSide } from '@/services/resolve-dispute';

/**
 * 冲突裁定屏（S3）
 * ---------------------------------------------------------------------------
 * 这一屏的产品主张是「系统不替用户做决定」，落在四件事上：
 *
 * 1. 双向并列（.duel = 1fr 1px 1fr）—— 两侧等宽，中间 1px 独立网格轨道。
 *    一侧更宽就是在暗示哪侧更重要。
 * 2. 「为什么这是真冲突」必须解释清楚 —— 不解释就等于让用户凭感觉裁定。
 * 3. 三个出口等宽等权，推荐项只加描边。
 * 4. 暂不决定弱化但不隐藏 —— 「还没想清楚」是真实且合理的状态。
 */

export const dynamic = 'force-dynamic';

export default async function DisputePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await getDispute(id);
  if (!d) notFound();

  return (
    <>
      <header className="topbar">
        <Link className="topbar__back" href="/">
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
          返回工作台
        </Link>
        <span className="topbar__crumb">{d.kbName} / 分歧裁定</span>
        <div className="topbar__spacer" />
        <span className="u-meta">
          待裁定 <span className="klipp-num">{d.pendingCount}</span> /{' '}
          <span className="klipp-num">{d.totalCount}</span>
        </span>
      </header>

      <div className="wrap" id="main">
        {/* ---------- 分歧主题 ---------- */}
        <div className="hero">
          <div className="hero__body">
            <div className="hero__eyebrow">
              <span className="chip chip--conflict">
                {d.status === 'resolved' ? '已裁定' : '需人裁定'}
              </span>
              <span className="klipp-label">
                {d.kbName} · v{d.currentVersion}
              </span>
            </div>
            <h1 className="hero__topic">{d.topic}</h1>
            <p className="hero__sub">
              系统没有自动覆盖任何一侧。既有结论仍在知识库中生效，新证据已记入分歧区。两侧论断都有实验或工程依据，需要你判断它们各自成立的条件。
            </p>
          </div>
        </div>

        {/* ---------- 双向并列：两侧等宽 ---------- */}
        <div className="duel">
          <DisputeSideView side={d.old} isOld />
          {/* 中缝：独立 1px 网格轨道，不是某一侧的 border */}
          <div className="duel__vline" role="presentation" />
          <DisputeSideView side={d.new} isOld={false} />
        </div>

        {/* ---------- 为何是真冲突 ---------- */}
        <div className="why">
          <div className="why__head">
            <span className="klipp-label why__label">为什么这是真冲突而非误判</span>
          </div>
          <p className="why__text">{d.why}</p>
        </div>

        {/* ---------- 出口 ---------- */}
        <DisputeExits
          disputeId={d.id}
          kbId={d.kbId}
          exits={d.exits}
          deferNote={d.deferNote}
          resolved={d.status === 'resolved'}
          resolutionLabel={d.resolution}
        />
      </div>
    </>
  );
}

function DisputeSideView({ side, isOld }: { side: DisputeSide; isOld: boolean }) {
  return (
    <section className="side">
      <div className="side__head">
        <span className="klipp-label">{side.label}</span>
        <div className="side__head-spacer" />
        <span className="u-meta">
          {isOld
            ? side.adoptedAtVersion !== null
              ? `v${side.adoptedAtVersion} 采纳`
              : '既有'
            : side.createdAt
              ? `${relativeTime(side.createdAt)}抓取`
              : '新抓取'}
        </span>
      </div>

      <div className="side__body">
        <p className="side__text">{side.body}</p>

        {side.quote ? (
          <QuoteFold
            label={
              side.chunkIndex !== null ? `原文引用片段 ¶${side.chunkIndex}` : '原文引用片段（仅来源标注）'
            }
            quote={side.quote}
          />
        ) : null}
      </div>

      <div className="side__foot">
        <div className="side__stats">
          {side.cardId ? (
            <Link className="srcpill" href={`/cards/${side.cardId}`}>
              {side.sourceLabel || side.cardTitle || '来源卡片'}
            </Link>
          ) : (
            <span className="srcpill">{side.sourceLabel || '来源未记录'}</span>
          )}
          {isOld && side.adoptedAtVersion !== null ? (
            <span className="stat">
              采纳于 <span className="klipp-num">v{side.adoptedAtVersion}</span>
            </span>
          ) : null}
          <span className="stat">
            {side.citedBy > 0 ? (
              <>
                已被 <span className="klipp-num">{side.citedBy}</span> 条引用支撑
              </>
            ) : (
              '尚未被引用'
            )}
          </span>
        </div>
      </div>
    </section>
  );
}
