import { Nav } from '@/components/Nav';
import { EmptyTrashButton, TrashActions } from '@/components/TrashActions';
import { relativeTime } from '@/lib/format';
import { getTrash } from '@/queries/trash';
import { getOwnerUserId } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 回收站
 * ---------------------------------------------------------------------------
 * ★ 每条都显示「还剩几天」★
 * 「保留 30 天」如果只写在说明文字里，用户无法知道某一条还剩多久。
 * 显示具体天数才是真的承诺，而不是一句口号。
 *
 * ★ 惰性清理的结果必须告知 ★
 * 打开这一页会顺手物理删除过期条目。如果不说，用户会觉得东西莫名消失了。
 */

export const dynamic = 'force-dynamic';

export default async function TrashPage() {
  const userId = await getOwnerUserId();
  if (!userId) {
    return (
      <div className="app">
        <Nav active="trash" />
        <div className="listpage" id="main">
          <div className="wrap">
            <h1 className="hero__topic">数据库还没有初始化</h1>
          </div>
        </div>
      </div>
    );
  }

  const [trash, nav] = await Promise.all([getTrash(userId), getNavData(userId)]);

  return (
    <div className="app">
      <Nav active="trash" {...nav} />

      <div className="listpage" id="main">
        <div className="wrap">
          <div className="hero">
            <div className="hero__body">
              <div className="hero__eyebrow">
                <span className="klipp-label">回收站</span>
              </div>
              <h1 className="hero__topic">
                {trash.items.length > 0
                  ? `${trash.items.length} 条已删除的卡片`
                  : '回收站是空的'}
              </h1>
              <p className="hero__sub">
                删除的卡片保留 <span className="klipp-num">{trash.retentionDays}</span>{' '}
                天，期间可随时还原。还原不会重新处理内容 —— 正文、摘要与标签保持原样。
                已经进入知识库的知识条目不会随卡片删除而消失，但它们的引用会标注为「来源已删除」。
              </p>
            </div>
          </div>

          {/* 惰性清理的结果如实告知 */}
          {trash.purgedNow > 0 ? (
            <p className="trash__purged">
              刚刚清理了 <span className="klipp-num">{trash.purgedNow}</span> 条超过{' '}
              {trash.retentionDays} 天的卡片。
            </p>
          ) : null}

          {trash.items.length > 0 ? (
            <div className="trash__head">
              <span className="klipp-label">已删除</span>
              <div className="trash__head-spacer" />
              <EmptyTrashButton count={trash.items.length} />
            </div>
          ) : null}

          {trash.items.length === 0 ? (
            <p className="searchempty__hint">
              在工作台上删除卡片后，它会先进入这里，而不是立刻消失。
            </p>
          ) : (
            <ul className="trashlist">
              {trash.items.map((item) => (
                <li className="trash" key={item.id}>
                  <div className="trash__body">
                    <div className="trash__top">
                      <span className="trash__title">{item.title || item.url}</span>
                      {item.categoryName ? (
                        <span className="klipp-label">{item.categoryName}</span>
                      ) : null}
                    </div>
                    {item.summaryShort ? (
                      <p className="trash__sum">{item.summaryShort}</p>
                    ) : null}
                    <div className="trash__meta">
                      <span className="trash__metaitem">{item.site}</span>
                      <span className="trash__metaitem">
                        删除于 {relativeTime(item.deletedAt)}
                      </span>
                      {item.chunkCount > 0 ? (
                        <span className="trash__metaitem">
                          <span className="klipp-num">{item.chunkCount}</span> 段正文
                        </span>
                      ) : null}
                      {item.citationCount > 0 ? (
                        <span className="trash__metaitem">
                          被 <span className="klipp-num">{item.citationCount}</span> 处引用
                        </span>
                      ) : null}
                      {/* 剩余天数：≤7 天时用警示色 —— 这时候用户该做决定了 */}
                      <span
                        className={`trash__days${item.daysLeft <= 7 ? ' trash__days--soon' : ''}`}
                      >
                        {item.daysLeft === 0
                          ? '今天到期'
                          : `还剩 ${item.daysLeft} 天`}
                      </span>
                    </div>
                  </div>

                  <TrashActions item={item} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
