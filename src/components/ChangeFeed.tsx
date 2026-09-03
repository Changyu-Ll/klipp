'use client';

import Link from 'next/link';
import { useState } from 'react';

import { IMPACT_VISIBILITY, type ImpactType } from '@/lib/constants';
import type { ChangeFeedView, SilentLogView } from '@/queries/workbench';

import { IconCaret } from './Icons';

const CHIP_CLASS: Record<ImpactType, string> = {
  ADD: 'chip--add',
  ENRICH: 'chip--enrich',
  CONFLICT: 'chip--conflict',
  DUPLICATE: 'chip--silent',
  IGNORE: 'chip--silent',
};

/**
 * L2 变更流 + L0 静默日志
 * ---------------------------------------------------------------------------
 * 三条不可违背的约束：
 *
 * 1. 默认全折叠，CONFLICT 是唯一默认展开项。
 *    初始展开状态直接取 IMPACT_VISIBILITY[type].defaultOpen，
 *    不在这里硬编码 —— 可见度规则的唯一定义在 constants.ts。
 *
 * 2. DUPLICATE / IGNORE 不进变更流，只进下方静默日志。
 *    但 IGNORE 必须附 AI 理由：静默不等于不可审计。
 *
 * 3. 右栏永远不能变成日志控制台。常驻条目上限由查询层控制（3 条），
 *    这里只负责折叠展开。
 */
export function ChangeFeed({
  items,
  silentLogs,
  sourceLabel,
}: {
  items: ChangeFeedView[];
  silentLogs: SilentLogView[];
  sourceLabel: string | null;
}) {
  /* ★ 只展开第一个待裁定，不是全部 ★
     IMPACT_VISIBILITY.CONFLICT.defaultOpen = true 是对的 ——
     冲突要人裁定，展开才能看到两侧论据。

     但它与另一条约束打架：「右栏不能变成日志控制台，常驻条目上限 3 条」。
     两个冲突同时展开就占满整个右栏，知识库内容一点空间都不剩。

     取「第一个」而非「全部」是因为裁定本来就是逐个做的 ——
     同时摆开两个冲突并不能让人更快做完，只会让两个都读不完整。 */
  const [openIds, setOpenIds] = useState<Set<string>>(() => {
    const first = items.find((i) => IMPACT_VISIBILITY[i.type].defaultOpen && !i.resolved);
    return new Set(first ? [first.id] : []);
  });

  function toggle(id: string): void {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (items.length === 0 && silentLogs.length === 0) {
    return (
      <section className="section" aria-label="本次变更">
        <div className="section__head">
          <span className="klipp-label">本次变更</span>
        </div>
        <p className="e-meta" style={{ marginBlockStart: 'var(--space-3)' }}>
          还没有变更。存入一个链接后，这里会显示它对知识库产生的具体影响。
        </p>
      </section>
    );
  }

  return (
    <section className="section" aria-label="本次变更">
      <div className="section__head">
        <span className="klipp-label">本次变更</span>
        <div className="section__spacer" />
        {sourceLabel ? <span className="e-meta">{sourceLabel}</span> : null}
      </div>

      {items.map((item, i) => {
        const isOpen = openIds.has(item.id);
        /* ★ 只有第一个待裁定给强调色底 ★
           多个琥珀块连成一片会互相稀释，视线没有落点。
           firstConflict 找的是「最该先处理的那一个」—— 只有它配得上最强权重。 */
        const isConflict = item.type === 'CONFLICT' && !item.resolved;
        const isTopConflict = isConflict && i === items.findIndex((x) => x.type === 'CONFLICT' && !x.resolved);
        const cls = [
          'chg',
          isOpen ? 'is-open' : '',
          isConflict ? 'chg--conflict' : '',
          isTopConflict ? 'is-top' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <article className={cls} key={item.id}>
            <button
              className="chg__row"
              type="button"
              onClick={() => toggle(item.id)}
              aria-expanded={isOpen}
            >
              <span className={`chip ${CHIP_CLASS[item.type]}`}>{item.type}</span>
              <span className="chg__text">{item.text}</span>
              <span className="chg__kb">
                {item.kbName}
                {item.kbVersionNumber ? ` · v${item.kbVersionNumber}` : ''}
              </span>
              {item.resolved && item.resolutionLabel ? (
                <span className="e-meta">已裁定 · {item.resolutionLabel}</span>
              ) : null}
              <IconCaret className="chg__caret" />
            </button>

            <div className="chg__panel">
              {item.body ? <p className="e-body">{item.body}</p> : null}
              {item.quote ? <blockquote className="e-quote">{item.quote}</blockquote> : null}
              {item.citeLabel ? (
                <p className="e-meta">
                  {item.evidenceChunkIndex !== null ? `依据段落 ¶${item.evidenceChunkIndex} · ` : ''}
                  {item.citeLabel}
                </p>
              ) : null}

              <div className="chg__acts">
                {item.disputeId && !item.resolved ? (
                  // CONFLICT 是唯一带主按钮的判定 —— 它必须不可忽略
                  <Link className="btn btn--primary btn--sm" href={`/disputes/${item.disputeId}`}>
                    去裁定
                  </Link>
                ) : (
                  <Link className="btn btn--secondary btn--sm" href={`/kb/${item.kbId}`}>
                    在知识库中查看
                  </Link>
                )}
              </div>
            </div>
          </article>
        );
      })}

      {/* L0 静默日志：只在这里出现，不占主界面 */}
      {silentLogs.length > 0 ? (
        <div className="silentlog">
          {silentLogs.map((log) => (
            <div className="silentlog__row" key={log.id}>
              <span className="silentlog__type">{log.type}</span>
              <span>{log.reason}</span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
