'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface Props {
  kbId: string;
  targetVersion: number;
  willUndo: { added: number; revised: number; enriched: number; removed: number };
  affectedTitles: string[];
  affectedCitations: number;
  resultingVersion: number;
  note: string;
}

interface RestoreOutcome {
  ok: boolean;
  restoredFrom?: number;
  versionBefore?: number;
  versionAfter?: number;
  itemCountBefore?: number;
  itemCountAfter?: number;
  copiedBlocks?: number;
  copiedCitations?: number;
  note?: string;
  message?: string;
}

/**
 * 恢复操作栏
 * ---------------------------------------------------------------------------
 * ★ 先预览再执行 ★
 * 恢复会改动整个知识库，所以第一次点击只展开影响说明，
 * 第二次点击才真的执行。这不是多此一举的确认弹窗 ——
 * 展开的内容是实时算出来的具体影响（撤销几条、影响哪些标题、
 * 多少处引用回退），用户看到的是后果本身而不是一句「确定吗」。
 */
export function RestoreBar({
  kbId,
  targetVersion,
  willUndo,
  affectedTitles,
  affectedCitations,
  resultingVersion,
  note,
}: Props) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<RestoreOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  const total = willUndo.added + willUndo.revised + willUndo.enriched + willUndo.removed;

  async function run(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/kb/${kbId}/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restoreTo: targetVersion }),
      });
      const body = (await res.json()) as RestoreOutcome;
      if (!res.ok || !body.ok) {
        setError(body.message ?? '恢复失败');
        return;
      }
      setOutcome(body);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '网络错误');
    } finally {
      setPending(false);
    }
  }

  if (outcome) {
    return (
      <div className="restore restore--done">
        <div className="restore__body">
          <span className="restore__t">
            已恢复到 v{outcome.restoredFrom} · 产生 v{outcome.versionAfter}
          </span>
          <span className="restore__d">{outcome.note}</span>
          <ul className="restore__facts">
            <li>
              <span className="klipp-label">版本</span>
              <span className="klipp-num">
                v{outcome.versionBefore} → v{outcome.versionAfter}
              </span>
            </li>
            <li>
              <span className="klipp-label">条目数</span>
              <span className="klipp-num">
                {outcome.itemCountBefore} → {outcome.itemCountAfter}
              </span>
            </li>
            <li>
              <span className="klipp-label">复制</span>
              <span>
                <span className="klipp-num">{outcome.copiedBlocks}</span> 个知识块 ·{' '}
                <span className="klipp-num">{outcome.copiedCitations}</span> 处引用
              </span>
            </li>
          </ul>
        </div>
        <a className="btn btn--primary" href={`/kb/${kbId}`}>
          查看知识库
        </a>
      </div>
    );
  }

  return (
    <div className="restore">
      <div className="restore__body">
        <span className="restore__t">恢复到 v{targetVersion}</span>
        <span className="restore__d">{note}</span>

        {expanded ? (
          <div className="restore__preview">
            <ul className="restore__facts">
              <li>
                <span className="klipp-label">将撤销</span>
                <span>
                  {total === 0 ? (
                    '两个版本内容相同，恢复不会产生任何变化'
                  ) : (
                    <>
                      {willUndo.added > 0 ? (
                        <>
                          新增 <span className="klipp-num">{willUndo.added}</span> 条{' '}
                        </>
                      ) : null}
                      {willUndo.revised > 0 ? (
                        <>
                          修订 <span className="klipp-num">{willUndo.revised}</span> 处{' '}
                        </>
                      ) : null}
                      {willUndo.enriched > 0 ? (
                        <>
                          补充 <span className="klipp-num">{willUndo.enriched}</span> 处{' '}
                        </>
                      ) : null}
                      {willUndo.removed > 0 ? (
                        <>
                          归档 <span className="klipp-num">{willUndo.removed}</span> 条
                        </>
                      ) : null}
                    </>
                  )}
                </span>
              </li>
              {affectedTitles.length > 0 ? (
                <li>
                  <span className="klipp-label">受影响条目</span>
                  <span>{affectedTitles.join('、')}</span>
                </li>
              ) : null}
              <li>
                <span className="klipp-label">引用回退</span>
                <span className="klipp-num">{affectedCitations} 处</span>
              </li>
              <li>
                <span className="klipp-label">恢复后版本</span>
                <span className="klipp-num">v{resultingVersion}</span>
              </li>
            </ul>
          </div>
        ) : null}

        {error ? (
          <p className="restore__error" role="status">
            {error}
          </p>
        ) : null}
      </div>

      {expanded ? (
        <>
          <button
            className="btn btn--secondary"
            type="button"
            onClick={() => setExpanded(false)}
            disabled={pending}
          >
            取消
          </button>
          <button
            className="btn btn--primary"
            type="button"
            onClick={() => void run()}
            disabled={pending}
          >
            {pending ? '正在恢复…' : `确认恢复到 v${targetVersion}`}
          </button>
        </>
      ) : (
        <button className="btn btn--secondary" type="button" onClick={() => setExpanded(true)}>
          预览恢复结果
        </button>
      )}
    </div>
  );
}
