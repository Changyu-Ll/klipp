import Link from 'next/link';

import { Nav } from '@/components/Nav';
import { relativeTime } from '@/lib/format';
import { listKnowledgeBases } from '@/queries/knowledge-base';
import { getOwnerUserId } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 知识库列表
 * ---------------------------------------------------------------------------
 * 每张卡片显示的是「这个知识库现在有多重」：条目数、版本号、来源卡片数、
 * 待裁定数。都是派生值，不存缓存列。
 */

export const dynamic = 'force-dynamic';

export default async function KbListPage() {
  const userId = await getOwnerUserId();
  if (!userId) {
    return (
      <div className="app">
        <Nav active="knowledge" />
        <div className="listpage" id="main">
          <div className="wrap">
            <h1 className="hero__topic">数据库还没有初始化</h1>
            <p className="hero__sub">请先执行 npm run db:migrate 与 npm run db:seed。</p>
          </div>
        </div>
      </div>
    );
  }

  const [kbs, nav] = await Promise.all([listKnowledgeBases(userId), getNavData(userId)]);

  return (
    <div className="app">
      <Nav active="knowledge" {...nav} />

      <div className="listpage" id="main">
        <div className="wrap">
          <div className="hero">
            <div className="hero__body">
              <div className="hero__eyebrow">
                <span className="klipp-label">知识库</span>
              </div>
              <h1 className="hero__topic">
                {kbs.length} 个类别知识库
              </h1>
              <p className="hero__sub">
                每个类别维护一份持续增量的知识文档。新收藏不是被堆进列表，而是被判定为对某个知识库的新增、补充、冲突或重复。
              </p>
            </div>
          </div>

          <div className="kbgrid">
            {kbs.map((kb) => (
              <Link className="kbcard" href={`/kb/${kb.id}`} key={kb.id}>
                <div className="kbcard__top">
                  <span className="kbcard__name">{kb.name}</span>
                  {Number(kb.openDisputeCount) > 0 ? (
                    <span className="badge-unread">
                      {kb.openDisputeCount}
                      <span className="sr">条待裁定</span>
                    </span>
                  ) : null}
                </div>

                {/* 概览摘要：让人不点进去就知道这个库讲什么。
                    之前整张卡片只有计数，四个库长得一模一样。 */}
                {kb.overview ? <p className="kbcard__overview">{kb.overview}</p> : null}

                {/* 最新一条知识。比「最后更新 3 天前」有信息量 ——
                    它展示的是内容而不是元数据。 */}
                {kb.latestBlockTitle ? (
                  <div className="kbcard__latest">
                    <span className="kbcard__latest-k">最新</span>
                    <span className="kbcard__latest-v">{kb.latestBlockTitle}</span>
                  </div>
                ) : null}

                <div className="kbcard__foot">
                  <div className="kbcard__stats">
                    <span className="kbcard__stat">
                      <span className="klipp-num">{kb.itemCount}</span> 条知识
                    </span>
                    <span className="kbcard__stat">
                      <span className="klipp-num">{kb.cardCount}</span> 张卡片
                    </span>
                    <span className="kbcard__stat klipp-label">v{kb.versionNumber ?? 1}</span>
                  </div>
                  <span className="kbcard__time">{relativeTime(kb.updatedAt)}</span>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
