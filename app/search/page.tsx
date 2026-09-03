import { Suspense } from 'react';

import { Nav } from '@/components/Nav';
import { SearchBox } from '@/components/SearchBox';
import { searchAll } from '@/queries/search';
import { getOwnerUserId } from '@/queries/workbench';
import { getNavData } from '@/queries/nav';

/**
 * 搜索页
 * ---------------------------------------------------------------------------
 * 首屏用服务端渲染出结果（URL 带 q 时可直接分享），
 * 后续输入由客户端组件增量查询。
 */

export const dynamic = 'force-dynamic';

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const sp = await searchParams;
  const q = (sp.q ?? '').trim();

  const userId = await getOwnerUserId();
  if (!userId) {
    return (
      <div className="app">
        <Nav active="search" />
        <div className="listpage" id="main">
          <div className="wrap">
            <h1 className="hero__topic">数据库还没有初始化</h1>
          </div>
        </div>
      </div>
    );
  }

  const [initial, nav] = await Promise.all([
    q === '' ? Promise.resolve(null) : searchAll(userId, q, { limit: 40 }),
    getNavData(userId),
  ]);

  return (
    <div className="app">
      <Nav active="search" {...nav} />

      <div className="listpage" id="main">
        <div className="wrap wrap--search">
          <div className="hero">
            <div className="hero__body">
              <div className="hero__eyebrow">
                <span className="klipp-label">搜索</span>
              </div>
              <h1 className="hero__topic">在全部收藏与知识里找</h1>
            </div>
          </div>

          <Suspense fallback={<p className="searchempty">加载中…</p>}>
            <SearchBox initial={initial} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
