'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface TrashItemData {
  id: string;
  title: string;
  url: string;
  site: string;
  summaryShort: string;
  categoryName: string | null;
  daysLeft: number;
  chunkCount: number;
  citationCount: number;
}

/**
 * 回收站条目操作
 * ---------------------------------------------------------------------------
 * 「彻底删除」需要二次确认，「还原」不需要。
 * 不对称是刻意的：还原是可逆的（还能再删），彻底删除不可逆。
 * 确认成本应当与不可逆程度成正比，而不是所有破坏性操作一律弹窗。
 */
export function TrashActions({ item }: { item: TrashItemData }) {
  const router = useRouter();
  const [pending, setPending] = useState<'restore' | 'purge' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restore(): Promise<void> {
    setPending('restore');
    setError(null);
    try {
      const res = await fetch('/api/trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId: item.id }),
      });
      const body = (await res.json()) as { ok: boolean; message?: string };
      if (!res.ok || !body.ok) {
        setError(body.message ?? '还原失败');
        return;
      }
      router.refresh();
    } finally {
      setPending(null);
    }
  }

  async function purge(): Promise<void> {
    setPending('purge');
    setError(null);
    try {
      const res = await fetch(`/api/trash?cardId=${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      const body = (await res.json()) as { ok: boolean; message?: string };
      if (!res.ok || !body.ok) {
        setError(body.message ?? '删除失败');
        return;
      }
      router.refresh();
    } finally {
      setPending(null);
      setConfirming(false);
    }
  }

  if (confirming) {
    return (
      <div className="trash__acts trash__acts--confirm">
        <span className="trash__warn">
          彻底删除不可恢复
          {item.citationCount > 0 ? (
            <>
              ，
              <span className="klipp-num">{item.citationCount}</span>{' '}
              处知识库引用会显示为「来源已删除」
            </>
          ) : null}
        </span>
        <button
          className="btn btn--quiet btn--sm"
          type="button"
          onClick={() => setConfirming(false)}
          disabled={pending !== null}
        >
          取消
        </button>
        <button
          className="btn btn--danger btn--sm"
          type="button"
          onClick={() => void purge()}
          disabled={pending !== null}
        >
          {pending === 'purge' ? '删除中…' : '确认彻底删除'}
        </button>
      </div>
    );
  }

  return (
    <div className="trash__acts">
      {error ? <span className="trash__error">{error}</span> : null}
      <button
        className="btn btn--secondary btn--sm"
        type="button"
        onClick={() => void restore()}
        disabled={pending !== null}
      >
        {pending === 'restore' ? '还原中…' : '还原'}
      </button>
      <button
        className="btn btn--quiet btn--sm"
        type="button"
        onClick={() => setConfirming(true)}
        disabled={pending !== null}
      >
        彻底删除
      </button>
    </div>
  );
}

/** 清空回收站 */
export function EmptyTrashButton({ count }: { count: number }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);

  async function run(): Promise<void> {
    setPending(true);
    try {
      await fetch('/api/trash?all=1', { method: 'DELETE' });
      router.refresh();
    } finally {
      setPending(false);
      setConfirming(false);
    }
  }

  if (count === 0) return null;

  if (confirming) {
    return (
      <div className="trash__acts trash__acts--confirm">
        <span className="trash__warn">将彻底删除全部 {count} 条，不可恢复</span>
        <button className="btn btn--quiet btn--sm" type="button" onClick={() => setConfirming(false)}>
          取消
        </button>
        <button
          className="btn btn--danger btn--sm"
          type="button"
          onClick={() => void run()}
          disabled={pending}
        >
          {pending ? '清空中…' : '确认清空'}
        </button>
      </div>
    );
  }

  return (
    <button className="btn btn--quiet btn--sm" type="button" onClick={() => setConfirming(true)}>
      清空回收站
    </button>
  );
}
