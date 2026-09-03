import Link from 'next/link';

import { STEP_KEYS, failCodeInfo, type ImpactType, type Stage } from '@/lib/constants';
import { confidencePercent, relativeTime, siteInitial } from '@/lib/format';
import type { CardView } from '@/queries/workbench';

/**
 * 卡片
 * ---------------------------------------------------------------------------
 * 五种处理状态的差异只走三条通道：左侧 2px 标记条 / 底色 / 高度。
 * 刻意不改圆角、不加投影、不改描边宽度。
 *
 * 左侧标记条固定在同一 x 坐标 —— 8 张卡片纵向排列时所有标记条形成一列，
 * 用户扫这一列就能读出整个流的健康度，不必逐卡阅读。
 */

const STAGE_CLASS: Record<Stage, string> = {
  submitted: 'card--parsing',
  parsing: 'card--parsing',
  snapshotting: 'card--parsing',
  ai: 'card--ai',
  unclassified: 'card--unclassified',
  done: 'card--done',
  failed: 'card--failed',
};

const IMPACT_CHIP_CLASS: Record<ImpactType, string> = {
  ADD: 'chip--add',
  ENRICH: 'chip--enrich',
  CONFLICT: 'chip--conflict',
  DUPLICATE: 'chip--silent',
  IGNORE: 'chip--silent',
};

function isProcessing(stage: Stage): boolean {
  return stage === 'submitted' || stage === 'parsing' || stage === 'snapshotting' || stage === 'ai';
}

export function CardItem({ card }: { card: CardView }) {
  const failInfo = failCodeInfo(card.failReason);
  const processing = isProcessing(card.stage);
  const progressPct = Math.round((card.completedSteps / STEP_KEYS.length) * 100);

  /* 卡片状态类。
     ★ pendingReview 要覆盖 stage 的映射结果 ★
     低置信度卡片的 stage 是 'done'（链路确实走完了），
     只按 stage 映射会给它 card--done，于是浅底与琥珀色条都不出现，
     而它恰恰是列表里唯一需要人做知识判断的一张 —— 不能没有标识。 */
  const stateClass = card.categoryPendingReview
    ? 'card--unclassified'
    : STAGE_CLASS[card.stage];

  return (
    <li className={`card ${stateClass}`}>
      <div className="card__favicon" aria-hidden>
        {siteInitial(card.site || card.url)}
      </div>

      <div className="card__body">
        <div className="card__srcline">
          <span className={`u-meta${card.stage === 'failed' ? ' field--kept' : ''}`}>
            {card.site || '未知站点'}
          </span>
          <span className="card__dot" aria-hidden />
          <span className="u-meta">{relativeTime(card.createdAt)}</span>
          {card.isManualText ? <span className="tag__origin">人工正文</span> : null}
        </div>

        <Link
          className={`u-title card__title${card.stage === 'failed' ? ' field--kept' : ''}`}
          href={`/cards/${card.id}`}
        >
          {card.title || card.url}
        </Link>

        {/* 失败态：已保留字段与缺失字段同屏对照。
            这是 PRD 7.2「失败时仍保留已获得信息并可重试」的界面落点。 */}
        {card.stage === 'failed' && failInfo ? (
          <div className="kv">
            <span className="kv__item field--kept">
              <span className="kv__mark kv__mark--ok">保留</span> {failInfo.kept}
            </span>
            <span className="kv__item field--lost">
              <span className="kv__mark kv__mark--no">缺失</span> {failInfo.lost}
            </span>
          </div>
        ) : card.summaryShort ? (
          <span className="card__summary">{card.summaryShort}</span>
        ) : processing ? (
          <div className="skeleton skeleton--summary" aria-hidden />
        ) : null}

        <div className="card__foot">
          {/* --- 处理中 --- */}
          {processing ? (
            <>
              <span className="chip chip--pending u-status">{card.stageNote || '处理中'}</span>
              <div className="proc">
                <div className="proc__track">
                  <div className="proc__fill" style={{ width: `${progressPct}%` }} />
                </div>
                <span className="u-meta klipp-num">
                  步骤 {card.completedSteps}/{STEP_KEYS.length}
                </span>
              </div>
              <div className="card__foot-spacer" />
            </>
          ) : null}

          {/* --- 待分类确认（低置信度） ---
              ★ 判据是 categoryPendingReview，不是 stage === 'unclassified' ★
              这两个是不同状态，之前用错了字段所以整块从不渲染：
                stage='unclassified'  = 分类这一步没跑完（AI 失败/未执行）
                categoryPendingReview = 跑完了，但置信度落在 0.55–0.79，需人确认
              真实数据里低置信度卡片的 stage 是 'done'（链路走完了），
              所以旧条件永远为假，置信度条和确认按钮都不会出现。 */}
          {card.categoryPendingReview || card.stage === 'unclassified' ? (
            <>
              <span className="chip chip--conflict u-status">待分类确认</span>
              <div className="conf conf--low">
                <span className="conf__pct">{confidencePercent(card.categoryConf)}</span>
                <div className="conf__track">
                  <div
                    className="conf__fill"
                    style={{ width: `${Math.round(card.categoryConf * 100)}%` }}
                  />
                </div>
              </div>
              <div className="card__foot-spacer" />
              <Link className="btn btn--secondary btn--sm" href={`/cards/${card.id}/classify`}>
                确认类别
              </Link>
            </>
          ) : null}

          {/* --- 解析失败 --- */}
          {card.stage === 'failed' && failInfo ? (
            <>
              <span className="chip chip--error u-status">解析失败 · {failInfo.label}</span>
              <div className="card__foot-spacer" />
              {failInfo.retryable ? (
                <Link className="btn btn--secondary btn--sm" href={`/cards/${card.id}`}>
                  重试
                </Link>
              ) : null}
              <Link className="btn btn--quiet btn--sm" href={`/cards/${card.id}#manual`}>
                手工粘贴正文
              </Link>
            </>
          ) : null}

          {/* --- 已完成 --- */}
          {card.stage === 'done' ? (
            <>
              <div className="card__tags">
                {card.tags
                  .filter((t) => t.kind === 'topic')
                  .slice(0, 1)
                  .map((t) => (
                    <span className="tag tag--topic" key={`topic-${t.name}`}>
                      {t.name}
                    </span>
                  ))}
                {card.tags
                  .filter((t) => t.kind === 'form')
                  .slice(0, 1)
                  .map((t) => (
                    <span className="tag tag--form" key={`form-${t.name}`}>
                      {t.name}
                    </span>
                  ))}
                {card.tags.length > 2 ? (
                  <span className="card__more">+{card.tags.length - 2}</span>
                ) : null}
              </div>
              <div className="card__foot-spacer" />
              <div className="card__impact">
                {/* 这里不再重复渲染「类别待确认」——
                    上方待确认分支已有同义 chip，且那里还带着置信度条与
                    确认按钮，上下文更完整。同一张卡挂两个同义标签是噪音。 */}
                {card.categoryName ? <span className="u-meta">{card.categoryName}</span> : null}
                {card.impacts.map((im) => (
                  <span className={`chip ${IMPACT_CHIP_CLASS[im.type]}`} key={im.type}>
                    {im.type}
                    {im.count > 1 ? ` ×${im.count}` : ''}
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </li>
  );
}
