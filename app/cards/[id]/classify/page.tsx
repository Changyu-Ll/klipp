import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { ClassifyForm } from '@/components/ClassifyForm';
import { Nav } from '@/components/Nav';
import { CONF_THRESHOLD } from '@/lib/constants';
import { formatDateTime } from '@/lib/format';
import { getCardDetail } from '@/queries/card-detail';
import { listKnowledgeBases } from '@/queries/knowledge-base';
import { getOwnerUserId } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 低置信度类别确认（设计稿 04）
 * ---------------------------------------------------------------------------
 * ★ 这一屏存在的意义就是「不替用户做决定」★
 * AI 给出了候选但最高置信度未达自动落类门槛。系统既没有自动新建类别，
 * 也没有强行归入最相近的一类 —— 两者都是替用户做了他没授权的决定。
 *
 * 与卡片详情用抽屉不同，这一屏是独立页面：它要求用户做一个决定，
 * 而决定需要完整的注意力，不该被背后的列表干扰。
 */

export const dynamic = 'force-dynamic';

export default async function ClassifyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const userId = await getOwnerUserId();
  if (!userId) notFound();

  const card = await getCardDetail(id);
  if (!card) notFound();

  // 已经确认过且不待复核的卡片没必要停在这一屏
  if (card.categoryCandidates === null && !card.categoryPendingReview) {
    redirect(`/cards/${id}`);
  }

  const [kbs, nav] = await Promise.all([listKnowledgeBases(userId), getNavData(userId)]);

  const stats = new Map(
    kbs.map((k) => [k.categoryId, { itemCount: Number(k.itemCount), cardCount: Number(k.cardCount) }]),
  );

  /* 候选列表。没有候选但标了待复核时，把已落的类别当作唯一候选展示 ——
     这对应 0.55–0.79 区间「落类但标待确认」的情形。 */
  const candidates = (
    card.categoryCandidates && card.categoryCandidates.length > 0
      ? card.categoryCandidates
      : card.categoryId && card.categoryName
        ? [
            {
              id: card.categoryId,
              name: card.categoryName,
              conf: card.categoryConf,
              why: '置信度落在待确认区间，系统已暂时归入此类，但需要你确认。',
            },
          ]
        : []
  ).map((c) => ({
    ...c,
    itemCount: stats.get(c.id)?.itemCount ?? 0,
    cardCount: stats.get(c.id)?.cardCount ?? 0,
  }));

  const topConf = candidates.reduce((m, c) => Math.max(m, c.conf), 0);
  const thresholdPct = Math.round(CONF_THRESHOLD.AUTO_ACCEPT * 100);

  return (
    <div className="app">
      <Nav active="workbench" {...nav} />

      <div className="listpage" id="main">
        <div className="wrap wrap--classify">
          <div className="hd">
            <div className="hd__crumb">
              <Link className="hd__back" href={`/cards/${id}`}>
                收件箱 / 待分类确认
              </Link>
              <div className="hd__spacer" />
              <span className="u-meta">
                最高置信度 <span className="klipp-num">{Math.round(topConf * 100)}%</span> ·
                低于自动落类阈值 <span className="klipp-num">{thresholdPct}%</span>
              </span>
            </div>

            <h1 className="hd__title">这张卡片的主类别需要你确认</h1>
            <p className="hd__sub">
              AI 给出了 <span className="klipp-num">{candidates.length}</span>{' '}
              个候选类别，但最高置信度未达到自动落类的门槛。系统没有自动新建类别，也没有强行归入最相近的一类——请你决定。
            </p>
          </div>

          {/* 卡片本体：做判断需要的原始材料 */}
          <div className="subject">
            <div className="subject__meta">
              <span className="u-meta">{card.site}</span>
              <span className="u-meta">·</span>
              <span className="u-meta">抓取于 {formatDateTime(card.createdAt)}</span>
              {card.parsed ? (
                <>
                  <span className="u-meta">·</span>
                  <span className="u-meta">
                    正文 <span className="klipp-num">{card.parsed.contentLength}</span> 字
                  </span>
                </>
              ) : null}
            </div>
            <h2 className="subject__title">{card.title || card.url}</h2>
            {card.summaryFull ? <p className="subject__sum">{card.summaryFull}</p> : null}

            {card.points.length > 0 ? (
              <ul className="subject__points">
                {card.points.slice(0, 3).map((p, i) => (
                  <li className="subject__point" key={i}>
                    {p.text}
                    {p.evidenceChunkIndex !== null ? (
                      <Link className="cite cite--para" href={`/cards/${id}#chunk-${p.evidenceChunkIndex}`}>
                        ¶{p.evidenceChunkIndex}
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {candidates.length === 0 ? (
            <p className="sec__empty">
              没有候选类别可供选择。可能是正文缺失导致分类未执行 ——
              <Link className="link" href={`/cards/${id}`}>
                回到卡片详情
              </Link>
              查看具体原因。
            </p>
          ) : (
            <ClassifyForm
              cardId={id}
              candidates={candidates}
              categories={kbs.map((k) => ({ id: k.categoryId, name: k.name }))}
            />
          )}
        </div>
      </div>
    </div>
  );
}
