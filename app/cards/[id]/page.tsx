import Link from 'next/link';
import { notFound } from 'next/navigation';

import { DrawerClose, DrawerShell } from '@/components/DrawerShell';
import { ManualTextForm } from '@/components/ManualTextForm';
import { RetryButtons } from '@/components/RetryButtons';
import { fetchConfig } from '@/lib/env';
import { formatDateTime, relativeTime } from '@/lib/format';
import { STEP } from '@/lib/constants';
import { getCardDetail, type CardDetail } from '@/queries/card-detail';

/**
 * 卡片详情（设计稿 02）＋ 解析失败兜底（设计稿 05）
 * ---------------------------------------------------------------------------
 * ★ 成功与失败是同一个页面的不同区块，不是两个页面 ★
 * PRD 的核心约定是「每个处理步骤状态独立，失败不连带丢弃已有数据」。
 * 如果失败跳到另一个页面，这个约定在界面上就不成立了 ——
 * 用户会以为失败的卡片「没了」。所以这里的做法是：
 * 已拿到的照常展示，没拿到的显式列出缺什么、为什么、怎么补。
 *
 * ★ 抽屉形态而非独立页 ★
 * 卡片详情是「看一眼就回去」的动作，不该丢失列表上下文。
 * 全站唯一允许 box-shadow 的地方就是这里（见 design tokens）。
 */

export const dynamic = 'force-dynamic';

export default async function CardDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const card = await getCardDetail(id);
  if (!card) notFound();

  const cfg = fetchConfig();
  const failedSteps = card.steps.filter((s) => s.state === STEP.FAIL);
  const hasContent = card.chunkCount > 0;
  const hasSummary = card.summaryFull !== '' || card.summaryShort !== '';

  const addCount = card.contributions.filter((c) => c.type === 'ADD').length;
  const enrichCount = card.contributions.filter((c) => c.type === 'ENRICH').length;
  const conflictCount = card.contributions.filter((c) => c.type === 'CONFLICT').length;

  return (
    <DrawerShell>
      <header className="drawer__head">
        <div className="drawer__topline">
          {addCount > 0 ? <span className="chip chip--add">ADD ×{addCount}</span> : null}
          {enrichCount > 0 ? <span className="chip chip--enrich">ENRICH ×{enrichCount}</span> : null}
          {conflictCount > 0 ? (
            <span className="chip chip--conflict">CONFLICT ×{conflictCount}</span>
          ) : null}
          <span className="u-status drawer__stage">
            {failedSteps.length > 0
              ? `${failedSteps.length} 步失败 · 已完成 ${card.completedSteps}/${card.totalSteps}`
              : card.completedSteps === card.totalSteps
                ? '全部完成'
                : `处理中 ${card.completedSteps}/${card.totalSteps}`}
          </span>
          {card.isManualText ? (
            <span className="chip chip--silent" title="正文由你手工粘贴，非抓取所得">
              人工提供正文
            </span>
          ) : null}
          <div className="drawer__topline-spacer" />
          <DrawerClose />
        </div>

        <h1 className="drawer__title">{card.title || card.url}</h1>

        <div className="drawer__urlrow">
          <a
            className="drawer__url"
            href={card.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
          >
            {card.url}
          </a>
          <span className="u-meta">·</span>
          <span className="u-meta">抓取于 {formatDateTime(card.createdAt)}</span>
          {card.parsed ? (
            <>
              <span className="u-meta">·</span>
              <span className="u-meta">
                正文 <span className="klipp-num">{card.parsed.contentLength}</span> 字 ·{' '}
                <span className="klipp-num">{card.chunkCount}</span> 段
              </span>
            </>
          ) : null}
        </div>
      </header>

      <div className="drawer__body">
        {/* ===== 失败区：只在真的失败时出现（设计稿 05）===== */}
        {card.failure ? <FailureSection card={card} minChars={cfg.minContentLength} /> : null}

        {/* ===== 摘要 ===== */}
        <section className="sec">
          <div className="sec__head">
            <span className="klipp-label">AI 摘要</span>
            <div className="sec__spacer" />
            {hasSummary ? (
              <RetryButtons cardId={card.id} steps={[{ key: 'ai', label: '重新生成' }]} />
            ) : null}
          </div>

          {hasSummary ? (
            <div className="sum">
              {card.summaryShort ? <p className="sum__lead">{card.summaryShort}</p> : null}
              {card.summaryFull ? <p className="sum__body">{card.summaryFull}</p> : null}
            </div>
          ) : (
            /* ★ 证据不足时不补写事实 ★
               没有正文就没有摘要，如实说明缺的是上游而不是给个空壳。 */
            <p className="sec__empty">
              {hasContent
                ? '正文已就位但摘要尚未生成。可在上方重试 AI 分析。'
                : '正文缺失，未生成摘要。AI 不会在证据不足时补写事实。'}
            </p>
          )}
        </section>

        {/* ===== 干货要点：每条挂原文依据角标 ===== */}
        <section className="sec">
          <div className="sec__head">
            <span className="klipp-label">干货要点</span>
            <div className="sec__spacer" />
            <span className="u-meta">
              {card.points.length > 0
                ? `${card.points.length} 条 · 每条可回原文核验`
                : '暂无'}
            </span>
          </div>

          {card.points.length === 0 ? (
            <p className="sec__empty">
              {hasContent ? '尚未提取要点。' : '正文缺失，未提取要点。'}
            </p>
          ) : (
            card.points.map((p, i) => (
              <div className="pt" key={i}>
                <span className="pt__n">{String(i + 1).padStart(2, '0')}</span>
                <div className="pt__body">
                  <p className="pt__text">
                    {p.text}
                    {/* ★ 段落号是可点的锚点，不是装饰 ★
                        「每条可回原文核验」如果点不动就是假的 */}
                    {p.evidenceChunkIndex !== null ? (
                      <a className="cite cite--para" href={`#chunk-${p.evidenceChunkIndex}`}>
                        ¶{p.evidenceChunkIndex}
                      </a>
                    ) : (
                      <span className="cite cite--none" title="这条要点没有对应的原文段落">
                        无依据
                      </span>
                    )}
                  </p>
                  {p.evidenceQuote ? (
                    <blockquote className="pt__quote">{p.evidenceQuote}</blockquote>
                  ) : null}
                </div>
              </div>
            ))
          )}
        </section>

        {/* ===== 分类与三类标签 ===== */}
        <section className="sec">
          <div className="sec__head">
            <span className="klipp-label">分类与标签</span>
            <div className="sec__spacer" />
            {card.categoryPendingReview || card.categoryCandidates ? (
              <Link className="btn btn--secondary btn--sm" href={`/cards/${card.id}/classify`}>
                确认类别
              </Link>
            ) : null}
          </div>

          <div className="tagrow">
            <span className="u-meta tagrow__k">主类别</span>
            <div className="tagrow__v">
              {card.categoryName ? (
                <>
                  <Link className="tag tag--topic tag--strong" href={`/kb/${card.categoryId}`}>
                    {card.categoryName}
                  </Link>
                  <ConfBar value={card.categoryConf} />
                  {card.categoryPendingReview ? (
                    <span className="chip chip--pending">待确认</span>
                  ) : (
                    <span className="tag__origin">AI</span>
                  )}
                </>
              ) : (
                <span className="sec__empty">
                  尚未归类。
                  {card.categoryCandidates
                    ? '置信度未达自动落类门槛，需你确认。'
                    : hasContent
                      ? ''
                      : '正文缺失，无法分类。'}
                </span>
              )}
            </div>
          </div>

          {(
            [
              ['topic', '主题对象'],
              ['form', '知识形态'],
              ['use', '使用场景'],
            ] as const
          ).map(([kind, label]) => (
            <div className="tagrow" key={kind}>
              <span className="u-meta tagrow__k">{label}</span>
              <div className="tagrow__v">
                {card.tags[kind].length === 0 ? (
                  <span className="sec__empty">—</span>
                ) : (
                  card.tags[kind].map((t) => (
                    <span className={`tag tag--${kind}`} key={t.name}>
                      {t.name}
                      <span className="tag__origin">
                        {t.source === 'human' ? '已修改' : 'AI'}
                      </span>
                    </span>
                  ))
                )}
              </div>
            </div>
          ))}
        </section>

        {/* ===== 快照 ===== */}
        <section className="sec">
          <div className="sec__head">
            <span className="klipp-label">快照</span>
            <div className="sec__spacer" />
            <span className="u-meta">原页面失效后仍可查看</span>
          </div>

          <div className="snap">
            <div className="snap__thumb">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M3 9h18" />
                <path d="M7 13h7" />
                <path d="M7 16h10" />
              </svg>
              <span>
                {card.snapshots.length > 0
                  ? `${card.snapshots.length} 份快照`
                  : '无快照'}
              </span>
            </div>
            <div className="snap__meta">
              <div className="snap__row">
                <span className="snap__row-k">抓取方式</span>
                <span className="klipp-num">
                  {card.parsed?.fetchMethod ?? '—'}
                  {card.isManualText ? '（人工提供正文）' : ''}
                </span>
              </div>
              <div className="snap__row">
                <span className="snap__row-k">抓取时间</span>
                <span>{formatDateTime(card.createdAt)}</span>
              </div>
              <div className="snap__row">
                <span className="snap__row-k">内容哈希</span>
                <span className="klipp-num">
                  {card.parsed?.contentHash
                    ? `${card.parsed.contentHash.slice(0, 4)}…${card.parsed.contentHash.slice(-4)}`
                    : '—'}
                </span>
              </div>
              <div className="snap__row">
                <span className="snap__row-k">解析器版本</span>
                <span className="klipp-num">{card.parsed?.parserVersion ?? '—'}</span>
              </div>
              {card.snapshots.length > 0 ? (
                <div className="snap__row">
                  <span className="snap__row-k">快照版本</span>
                  <span className="klipp-num">
                    {card.snapshots.map((s) => `${s.type} v${s.version}`).join(' · ')}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* ===== 本卡对知识库的贡献 ===== */}
        <section className="sec">
          <div className="sec__head">
            <span className="klipp-label">本卡对知识库的贡献</span>
            <div className="sec__spacer" />
            {card.contributions[0] ? (
              <span className="u-meta">
                {card.contributions[0].kbName}
                {card.kbVersionNumber ? ` · v${card.kbVersionNumber}` : ''}
              </span>
            ) : null}
          </div>

          {card.contributions.length === 0 && card.silent.length === 0 ? (
            <p className="sec__empty">
              {hasSummary
                ? '这张卡片尚未进入知识库。'
                : '摘要缺失，未执行知识入库。'}
            </p>
          ) : (
            <div className="contrib">
              <div className="contrib__head">
                {addCount > 0 ? <span className="chip chip--add">ADD ×{addCount}</span> : null}
                {enrichCount > 0 ? (
                  <span className="chip chip--enrich">ENRICH ×{enrichCount}</span>
                ) : null}
                {conflictCount > 0 ? (
                  <span className="chip chip--conflict">CONFLICT ×{conflictCount}</span>
                ) : null}
                <div className="contrib__head-spacer" />
                {card.silent.length > 0 ? (
                  <span className="u-meta">
                    {card.silent.map((s) => s.type).join(' · ')} 未改动知识库
                  </span>
                ) : null}
              </div>

              {card.contributions.map((c, i) => (
                <div
                  className={`contrib__item contrib__item--${c.type.toLowerCase()}`}
                  key={i}
                >
                  <span className={`chip chip--${c.type.toLowerCase()}`}>{c.type}</span>
                  <div className="contrib__body">
                    <p className="contrib__t">{c.title}</p>
                    <span className="u-meta">
                      {c.section ? `写入「${c.section}」` : '记录为分歧'}
                      {c.evidenceChunkIndex !== null ? ` · 依据 ¶${c.evidenceChunkIndex}` : ''}
                    </span>
                  </div>
                  <Link
                    className="btn btn--quiet btn--sm contrib__go"
                    href={`/kb/${c.kbId}${c.anchor}`}
                  >
                    查看
                  </Link>
                </div>
              ))}

              {/* 静默处理：不进主流但可审计 */}
              {card.silent.map((s, i) => (
                <div className="contrib__item contrib__item--silent" key={`s-${i}`}>
                  <span className="contrib__silenttype">{s.type}</span>
                  <div className="contrib__body">
                    <p className="contrib__silentreason">{s.reason}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* ===== 正文段落：要点的 ¶N 锚点落点 ===== */}
        {card.chunks.length > 0 ? (
          <section className="sec">
            <div className="sec__head">
              <span className="klipp-label">正文</span>
              <div className="sec__spacer" />
              <span className="u-meta">
                <span className="klipp-num">{card.chunks.length}</span> 段 · 段落号与引用一致
              </span>
            </div>
            <div className="chunks">
              {card.chunks.map((ch) => (
                <div className="chunk" id={`chunk-${ch.chunkIndex}`} key={ch.chunkIndex}>
                  <span className="chunk__n">¶{ch.chunkIndex}</span>
                  <p className="chunk__text">{ch.text}</p>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <footer className="drawer__foot">
          <span className="u-meta">
            创建 {relativeTime(card.createdAt)} · 更新 {relativeTime(card.updatedAt)}
            {card.isSeed ? ' · 种子数据' : ''}
          </span>
        </footer>
      </div>
    </DrawerShell>
  );
}

/* ==========================================================================
   失败区（设计稿 05）
   ========================================================================== */

function FailureSection({ card, minChars }: { card: CardDetail; minChars: number }) {
  const f = card.failure;
  if (!f) return null;

  return (
    <section className="sec fail">
      <div className="fail__head">
        <span className="chip chip--error">{f.label}</span>
        <span className="fail__code">{f.code}</span>
        <div className="sec__spacer" />
        <span className="u-meta">已成功的步骤不受影响</span>
      </div>

      <p className="fail__desc">{f.desc}</p>
      {f.detail ? <p className="fail__detail">{f.detail}</p> : null}

      {/* ★ 已保留 vs 未获取 并列 ★
          这是「失败不连带丢弃已有数据」在界面上的证明。
          文案来自 FAIL_CODES 单一定义，不在这里另写一份。 */}
      <div className="fail__cols">
        <div className="fail__col">
          <span className="klipp-label">已保留的字段</span>
          <ul className="fail__list">
            {f.kept.map((k) => (
              <li className="fail__item fail__item--kept" key={k}>
                {k}
              </li>
            ))}
          </ul>
        </div>
        <div className="fail__col">
          <span className="klipp-label">未获取的字段</span>
          <ul className="fail__list">
            {f.lost.map((k) => (
              <li className="fail__item fail__item--lost" key={k}>
                {k}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* 分步状态：每步的 attempt 与错误码，让「失败可观测」不是口号 */}
      <div className="fail__steps">
        <span className="klipp-label">分步状态</span>
        <ul className="steps">
          {card.steps.map((s) => (
            <li className={`step step--${s.state}`} key={s.key}>
              <span className="step__label">{s.label}</span>
              <span className="step__state">{stepStateText(s.state)}</span>
              {s.attempt > 1 ? <span className="step__attempt">已试 {s.attempt} 次</span> : null}
              {s.errorCode ? <span className="step__err">{s.errorCode}</span> : null}
              {s.durationMs !== null ? (
                <span className="step__ms">{s.durationMs}ms</span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      {f.retryable ? (
        <div className="fail__acts">
          <RetryButtons
            cardId={card.id}
            steps={card.steps
              .filter((s) => s.state === STEP.FAIL)
              .map((s) => ({ key: s.key, label: `重试${s.label}` }))}
          />
          <span className="u-meta">每步状态独立，可单独重试</span>
        </div>
      ) : (
        <p className="fail__norety">
          这类失败重试不会有不同结果（{f.code}）。系统不会尝试绕过登录或付费墙限制 ——
          可用下方手工粘贴正文继续。
        </p>
      )}

      {/* 正文缺失时给兜底入口 */}
      {card.chunkCount === 0 ? <ManualTextForm cardId={card.id} minChars={minChars} /> : null}
    </section>
  );
}

function stepStateText(state: string): string {
  switch (state) {
    case STEP.OK:
      return '完成';
    case STEP.FAIL:
      return '失败';
    case STEP.RUNNING:
      return '进行中';
    case STEP.SKIPPED:
      return '依赖上游，未执行';
    default:
      return '待执行';
  }
}

function ConfBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const level = pct >= 80 ? 'high' : pct >= 55 ? 'mid' : 'low';
  return (
    <span className={`conf conf--${level}`}>
      <span className="conf__pct">{pct}%</span>
      <span className="conf__track">
        <span className="conf__fill" style={{ width: `${pct}%`, display: 'block' }} />
      </span>
    </span>
  );
}
