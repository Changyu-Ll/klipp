'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * 单步重试
 * ---------------------------------------------------------------------------
 * ★ 按步重试而不是「整卡重跑」★
 * 整卡重跑会把已经成功的步骤也重做一遍 —— 既浪费 AI 调用，
 * 也可能让原本正确的摘要变成另一个版本，用户会以为重试改坏了东西。
 * 每步状态独立是 PRD 的核心约定，重试粒度必须与之一致。
 */
export function RetryButtons({
  cardId,
  steps,
}: {
  cardId: string;
  steps: Array<{ key: string; label: string }>;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function retry(step: string): Promise<void> {
    setPending(step);
    setError(null);
    try {
      const path =
        step === 'ai' ? `/api/cards/${cardId}/analyze` : `/api/cards/${cardId}/retry/${step}`;
      const res = await fetch(path, { method: 'POST' });
      const body = (await res.json()) as { ok: boolean; message?: string };
      if (!res.ok || !body.ok) {
        setError(body.message ?? '重试失败');
        return;
      }
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '网络错误');
    } finally {
      setPending(null);
    }
  }

  if (steps.length === 0) return null;

  return (
    <span className="retry">
      {steps.map((s) => (
        <button
          className="btn btn--quiet btn--sm"
          type="button"
          key={s.key}
          onClick={() => void retry(s.key)}
          disabled={pending !== null}
        >
          {pending === s.key ? '重试中…' : s.label}
        </button>
      ))}
      {error ? <span className="retry__err">{error}</span> : null}
    </span>
  );
}
