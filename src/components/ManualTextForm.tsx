'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * 手工粘贴正文（设计稿 05 的兜底路径）
 * ---------------------------------------------------------------------------
 * ★ 为什么要有这条路径 ★
 * 登录墙与反爬来源抓不到正文，但用户自己能看到。与其让这张卡片停在
 * 「失败」状态，不如允许他把正文粘进来继续走完 AI 流程。
 *
 * ★ 但必须留痕 ★
 * 提交后卡片被标记 isManualText=true，界面上显示「人工提供正文」。
 * 这不是为了免责，而是因为正文来源会影响可信度判断 ——
 * 用户三个月后回看这张卡时，需要知道正文是抓来的还是自己贴的。
 */
export function ManualTextForm({
  cardId,
  minChars,
}: {
  cardId: string;
  minChars: number;
}) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [stage, setStage] = useState<'idle' | 'submitting' | 'analyzing' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ chunkCount: number; contentLength: number } | null>(null);

  const len = text.trim().length;
  const tooShort = len > 0 && len < minChars;

  async function submit(): Promise<void> {
    setError(null);
    setStage('submitting');
    try {
      const res = await fetch(`/api/cards/${cardId}/manual-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.trim(), ...(title.trim() ? { title: title.trim() } : {}) }),
      });
      const body = (await res.json()) as {
        ok: boolean;
        message?: string;
        chunkCount?: number;
        contentLength?: number;
      };
      if (!res.ok || !body.ok) {
        setError(body.message ?? '提交失败');
        setStage('idle');
        return;
      }
      setResult({ chunkCount: body.chunkCount ?? 0, contentLength: body.contentLength ?? 0 });

      /* 正文就位后继续走 AI 流程。
         不自动串下去的话用户还得再点一次「重试」，而他刚才的动作
         明确表达了「我要把这张卡处理完」。 */
      setStage('analyzing');
      const an = await fetch(`/api/cards/${cardId}/analyze`, { method: 'POST' });
      if (!an.ok) {
        const ab = (await an.json()) as { message?: string };
        setError(`正文已保存，但摘要分析失败：${ab.message ?? '未知错误'}。可在上方单独重试。`);
      }
      setStage('done');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '网络错误');
      setStage('idle');
    }
  }

  if (stage === 'done') {
    return (
      <div className="manual manual--done">
        <p className="manual__desc">
          正文已保存并标记为「人工提供正文」，共{' '}
          <span className="klipp-num">{result?.contentLength ?? 0}</span> 字 ·{' '}
          <span className="klipp-num">{result?.chunkCount ?? 0}</span> 段。
        </p>
        {error ? <p className="manual__err">{error}</p> : null}
        <button className="btn btn--secondary btn--sm" type="button" onClick={() => router.refresh()}>
          刷新查看结果
        </button>
      </div>
    );
  }

  const busy = stage !== 'idle';

  return (
    <div className="manual" id="manual">
      <div className="manual__head">
        <span className="klipp-label">手工粘贴正文</span>
        <span className="u-meta">用于登录墙 / 反爬来源的兜底</span>
      </div>

      <p className="manual__desc">
        粘贴你自己能访问到的正文。系统会把它标记为「人工提供正文」并单独记录来源方式，随后照常执行摘要、分类、标签与知识库入库——AI
        不会改写你粘贴的内容，只做清洗与结构化。
      </p>

      <input
        className="input manual__title"
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="标题（可选，留空则沿用已抓到的标题）"
        aria-label="标题"
        disabled={busy}
      />

      <textarea
        className="manual__area"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="把正文粘贴到这里…"
        aria-label="正文"
        rows={9}
        disabled={busy}
      />

      <div className="manual__foot">
        <span className={`manual__count${tooShort ? ' manual__count--short' : ''}`}>
          <span className="klipp-num">{len}</span> / 至少 {minChars} 字
        </span>
        <div className="manual__spacer" />
        {error ? <span className="manual__err">{error}</span> : null}
        <button
          className="btn btn--primary btn--sm"
          type="button"
          onClick={() => void submit()}
          disabled={busy || len < minChars}
        >
          {stage === 'submitting' ? '保存正文…' : stage === 'analyzing' ? '生成摘要…' : '提交并继续处理'}
        </button>
      </div>

      <p className="manual__note">
        正文需不少于 {minChars} 字，否则会被标记为「解析不完整」——证据不足时 AI 不会补写事实。
      </p>
    </div>
  );
}
