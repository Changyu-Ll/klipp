import Link from 'next/link';

import { relativeTime } from '@/lib/format';
import type { KbView } from '@/queries/workbench';

/**
 * 知识库列表
 * ---------------------------------------------------------------------------
 * 计数器必须带 tabular-nums（.kb-counter 已设）。
 * 这不是细节洁癖：L1 连线抵达时计数器会跳动，比例数字会导致宽度变化，
 * 进而带动整行重排，让 400ms 的连线动画看起来「抖」。
 *
 * itemCount 是从 knowledge_blocks 实时数出来的，不是缓存列。
 * 界面上写的数字必须等于知识库里真实存在的条目数。
 */
export function KbList({ kbs, targetKbId }: { kbs: KbView[]; targetKbId?: string | null }) {
  return (
    <section className="section" aria-label="知识库列表">
      <div className="section__head">
        <span className="klipp-label">我的知识库</span>
        <div className="section__spacer" />
        <span className="e-meta">按最近更新</span>
      </div>

      {kbs.map((kb) => (
        <Link
          className={`kb${targetKbId === kb.id ? ' is-target' : ''}`}
          href={`/kb/${kb.id}`}
          key={kb.id}
          id={`kb-${kb.id}`}
        >
          <div className="kb__top">
            <span className="kb__name">{kb.name}</span>
            <span className="kb-counter" data-kb-counter={kb.id}>
              {kb.itemCount}
              <span className="sr"> 条知识</span>
            </span>
          </div>
          <div className="kb__foot">
            <span className="e-meta">
              v{kb.versionNumber} · {kb.sourceCount} 张来源卡片
            </span>
            <div className="kb__foot-spacer" />
            {kb.unreadCount > 0 ? (
              <span className="badge-unread">
                {kb.unreadCount}
                <span className="sr">条待裁定</span>
              </span>
            ) : null}
            <span className="e-meta">{relativeTime(kb.updatedAt)}</span>
          </div>
        </Link>
      ))}
    </section>
  );
}
