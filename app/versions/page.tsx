import Link from 'next/link';

import { Nav } from '@/components/Nav';
import { relativeTime } from '@/lib/format';
import { listKnowledgeBases } from '@/queries/knowledge-base';
import { listVersions } from '@/services/version-diff';
import { getOwnerUserId } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 版本历史总览
 * ---------------------------------------------------------------------------
 * Nav 上的「版本历史」入口。版本是按知识库分别演进的，
 * 所以这一页的作用是选一个知识库进去看它的版本链。
 *
 * 顺手展示每个知识库最近一次变更 —— 这样「哪个知识库最近动过」
 * 不用逐个点进去才知道。
 */

export const dynamic = 'force-dynamic';

export default async function VersionsIndexPage() {
  const userId = await getOwnerUserId();
  if (!userId) {
    return (
      <div className="app">
        <Nav active="history" />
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

  const withVersions = await Promise.all(
    kbs.map(async (kb) => ({
      kb,
      versions: await listVersions(kb.id),
    })),
  );

  const totalVersions = withVersions.reduce((n, w) => n + w.versions.length, 0);

  return (
    <div className="app">
      <Nav active="history" {...nav} />

      <div className="listpage" id="main">
        <div className="wrap">
          <div className="hero">
            <div className="hero__body">
              <div className="hero__eyebrow">
                <span className="klipp-label">版本历史</span>
              </div>
              <h1 className="hero__topic">
                共 {totalVersions} 个版本 · 全部可恢复
              </h1>
              <p className="hero__sub">
                每次知识库变动都产生一个不可变版本，持有该版本下的完整知识快照。因此对比任意两版是纯比对，恢复任意版本也不会让后续历史悬空——恢复本身也是一个新版本。
              </p>
            </div>
          </div>

          <div className="vlist">
            {withVersions.map(({ kb, versions }) => {
              const latest = versions[0];
              return (
                <Link className="vrow" href={`/kb/${kb.id}/versions`} key={kb.id}>
                  <div className="vrow__body">
                    <div className="vrow__top">
                      <span className="vrow__name">{kb.name}</span>
                      <span className="klipp-label">v{latest?.versionNumber ?? 1}</span>
                    </div>
                    <span className="vrow__sum">
                      {latest?.changeSummary || '（无变更说明）'}
                    </span>
                    <div className="vrow__meta">
                      <span className="u-meta">
                        <span className="klipp-num">{versions.length}</span> 个版本
                      </span>
                      <span className="u-meta">
                        <span className="klipp-num">{latest?.itemCount ?? 0}</span> 条知识
                      </span>
                      {latest?.triggeredByTitle ? (
                        <span className="u-meta">由「{latest.triggeredByTitle}」触发</span>
                      ) : latest?.createdByResolution ? (
                        <span className="u-meta">由裁定产生</span>
                      ) : null}
                    </div>
                  </div>
                  <span className="vrow__time">
                    {latest ? relativeTime(latest.createdAt) : ''}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
