import Link from 'next/link';
import { notFound } from 'next/navigation';

import { DiffFold } from '@/components/DiffFold';
import { RestoreBar } from '@/components/RestoreBar';
import { relativeTime } from '@/lib/format';
import { diffVersions, listVersions, type BlockDiff } from '@/services/version-diff';

/**
 * 知识库版本对比（S7）
 * ---------------------------------------------------------------------------
 * ★ 单栏内联标注，不是左右分栏 ★（design/klipp-07-version-diff.html）
 * 左右分栏适合代码 diff —— 逐行对齐、改动局部。知识块是整段重写，
 * 左右分栏会让读者在两列之间来回跳，反而看不清「这一版讲的还是同一件事吗」。
 * 单栏内联把变更嵌在原文流里，保住了「这是一份可读文档」的质感。
 *
 * ★ 未变更段折叠 ★
 * diff 页要回答「这一版改了什么」，未变更内容是噪音。但折叠不是删除 ——
 * 点开能看到具体条目，因为「什么没变」有时也是重要信息。
 */

export const dynamic = 'force-dynamic';

export default async function VersionDiffPage({
  params,
  searchParams,
}: {
  params: Promise<{ kbId: string }>;
  searchParams: Promise<{ head?: string; base?: string }>;
}) {
  const { kbId } = await params;
  const sp = await searchParams;

  const head = sp.head !== undefined ? Number(sp.head) : undefined;
  const base = sp.base !== undefined ? Number(sp.base) : undefined;

  const [versions, diff] = await Promise.all([
    listVersions(kbId),
    diffVersions(
      kbId,
      Number.isInteger(head) ? head : undefined,
      Number.isInteger(base) ? base : undefined,
    ),
  ]);

  if (!diff || versions.length === 0) notFound();

  return (
    <>
      <header className="topbar">
        <Link className="topbar__back" href={`/kb/${kbId}`}>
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
          返回知识库
        </Link>
        <span className="topbar__crumb">{diff.kbName} / 版本历史</span>
        <div className="topbar__spacer" />
        <span className="u-meta">
          共 <span className="klipp-num">{versions.length}</span> 个版本 · 全部可恢复
        </span>
      </header>

      <div className="vpage" id="main">
        {/* ---------- 版本时间轴 ---------- */}
        <nav className="tl" aria-label="版本时间轴">
          <div className="tl__head">
            <span className="klipp-label">版本时间轴</span>
            <div className="tl__spacer" />
            <span className="u-meta">最新在上</span>
          </div>

          {versions.map((v) => {
            const isHead = v.versionNumber === diff.head.versionNumber;
            const isBase = diff.base?.versionNumber === v.versionNumber;
            const cls = ['ver', isHead ? 'is-head' : '', isBase ? 'is-base' : '']
              .filter(Boolean)
              .join(' ');

            /* 点某一版 = 把它作为 head 与它的父版本对比。
               这是最常见的意图：「这一版改了什么」。 */
            return (
              <Link className={cls} href={`/kb/${kbId}/versions?head=${v.versionNumber}`} key={v.id}>
                <div className="ver__top">
                  <span className="ver__no">v{v.versionNumber}</span>
                  {v.isCurrent ? <span className="chip chip--add ver__chip">当前</span> : null}
                  {isBase ? <span className="chip chip--pending ver__chip">对比基准</span> : null}
                  <div className="ver__spacer" />
                  <span className="ver__time">{relativeTime(v.createdAt)}</span>
                </div>
                <span className="ver__sum">{v.changeSummary || '（无变更说明）'}</span>
                <div className="ver__counts">
                  {Object.entries(v.changeCounts).map(([type, n]) => (
                    <span className={`cnt cnt--${type.toLowerCase()}`} key={type}>
                      {type} ×{n}
                    </span>
                  ))}
                  <span className="cnt cnt--items">{v.itemCount} 条</span>
                </div>
                {v.createdByResolution ? (
                  <span className="ver__from">由裁定产生</span>
                ) : v.triggeredByTitle ? (
                  <span className="ver__from">由「{v.triggeredByTitle}」触发</span>
                ) : null}
              </Link>
            );
          })}
        </nav>

        {/* ---------- diff 主体 ---------- */}
        <main className="diff">
          <div className="diff__head">
            <div className="diff__pair">
              <span className="diff__pill">
                {diff.base ? `v${diff.base.versionNumber}` : '空'}
              </span>
              <svg
                className="diff__arrow"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M5 12h14" />
                <path d="M14 7l5 5-5 5" />
              </svg>
              <span className="diff__pill">v{diff.head.versionNumber}</span>
            </div>
            <span className="u-meta">
              {diff.changes.length} 处变更 · {diff.counts.unchanged} 段未变更
            </span>
            <div className="diff__head-spacer" />
            <div className="diff__legend">
              <span className="lg">
                <span className="lg__sw lg__sw--add" />
                新增
              </span>
              <span className="lg">
                <span className="lg__sw lg__sw--rev" />
                修订
              </span>
            </div>
          </div>

          <div className="diff__body klipp-col-editorial is-fullpage">
            {diff.base === null ? (
              <p className="e-body">
                v{diff.head.versionNumber} 是这个知识库的第一个版本，没有可对比的上一版。下方列出它建立时写入的全部内容。
              </p>
            ) : null}

            {diff.changes.length === 0 && diff.counts.unchanged === 0 ? (
              <p className="e-body">这个版本没有知识条目。</p>
            ) : null}

            {diff.changes.length === 0 && diff.counts.unchanged > 0 ? (
              <p className="e-body">
                两个版本的知识内容完全相同。
                {diff.head.changeSummary ? `本版说明：${diff.head.changeSummary}。` : ''}
              </p>
            ) : null}

            {diff.changes.map((c) => (
              <ChangeBlock change={c} key={`${c.kind}-${c.blockKey}`} />
            ))}

            {diff.unchanged.map((u) => (
              <DiffFold section={u.section} titles={u.titles} key={u.section} />
            ))}
          </div>
        </main>
      </div>

      {/* ---------- 恢复操作栏 ---------- */}
      {diff.restorePreview ? (
        <div className="vpage__foot">
          <RestoreBar
            kbId={kbId}
            targetVersion={diff.restorePreview.targetVersionNumber}
            willUndo={diff.restorePreview.willUndo}
            affectedTitles={diff.restorePreview.affectedTitles}
            affectedCitations={diff.restorePreview.affectedCitations}
            resultingVersion={diff.restorePreview.resultingVersion}
            note={diff.restorePreview.note}
          />
        </div>
      ) : null}
    </>
  );
}

const KIND_LABEL: Record<BlockDiff['kind'], { text: string; chip: string; cls: string }> = {
  added: { text: '新增', chip: 'chip--add', cls: 'block--added' },
  revised: { text: '修订', chip: 'chip--conflict', cls: 'block--revised' },
  enriched: { text: '补充', chip: 'chip--enrich', cls: 'block--enriched' },
  archived: { text: '归档', chip: 'chip--silent', cls: 'block--archived' },
  removed: { text: '移除', chip: 'chip--silent', cls: 'block--archived' },
  unchanged: { text: '未变', chip: 'chip--silent', cls: '' },
};

function ChangeBlock({ change }: { change: BlockDiff }) {
  const meta = KIND_LABEL[change.kind];

  return (
    <article className={`chb ${meta.cls}`}>
      <div className="chb__head">
        <h3 className="e-h3">{change.title}</h3>
        <span className={`chip ${meta.chip}`}>{meta.text}</span>
        {change.userLocked ? <span className="chip chip--silent">已锁定</span> : null}
      </div>

      {change.prevTitle ? (
        <p className="e-meta chb__rename">
          标题原为「{change.prevTitle}」
        </p>
      ) : null}

      {/* removed：只有旧内容，用删除样式整段标注 */}
      {change.kind === 'removed' || change.kind === 'archived' ? (
        <p className="e-body">
          <span className="diff-del">{change.prevBody ?? ''}</span>
        </p>
      ) : null}

      {/* added：只有新内容 */}
      {change.kind === 'added' ? <p className="e-body">{change.body}</p> : null}

      {/* revised / enriched：先给完整正文，再单独标出变化的那一段。
          ★ 行内 diff 只标真正变的部分 ★ 整段都标成红绿会让人看不出改了哪里。

          ENRICH 与 REVISE 的呈现差异（服务层已把两者的对比文本都塞进 inline）：
            revised  —— body 变了，inline 是正文的增删，接在正文后面读得通
            enriched —— body 没变，inline 装的是 enrichNote 的增删，
                        它不是正文的一部分，直接紧贴正文会让人误读成
                        「正文多了一句」。所以给它一个带标签的容器，
                        说清这是对既有结论的补充而非结论本身的改动。 */}
      {change.kind === 'revised' || change.kind === 'enriched' ? (
        <>
          <p className="e-body">{change.kind === 'revised' ? change.body : change.prevBody}</p>
          {change.inline && (change.inline.removed || change.inline.added) ? (
            change.kind === 'enriched' ? (
              <div className="chb__note">
                <span className="klipp-label chb__note-k">
                  {change.inline.removed ? '补充说明已更新' : '本版新增补充'}
                </span>
                {change.inline.added ? (
                  <p className="e-body chb__note-v">{change.inline.added}</p>
                ) : null}
                {change.inline.removed ? (
                  <p className="e-body chb__note-prev">
                    <span className="diff-del">{change.inline.removed}</span>
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="e-body chb__inline">
                {change.inline.removed ? (
                  <span className="diff-del">{change.inline.removed}</span>
                ) : null}
                {change.inline.added ? (
                  <span className="diff-ins">{change.inline.added}</span>
                ) : null}
              </p>
            )
          ) : null}
        </>
      ) : null}

      {change.citations.length > 0 ? (
        <div className="chb__src">
          <span className="klipp-label">来源</span>
          {change.citations.map((c, i) =>
            c.cardId ? (
              <Link className="srcpill" href={`/cards/${c.cardId}`} key={i}>
                {c.sourceLabel}
              </Link>
            ) : (
              <span className="srcpill srcpill--gone" key={i}>
                {c.sourceLabel}
              </span>
            ),
          )}
        </div>
      ) : null}
    </article>
  );
}
