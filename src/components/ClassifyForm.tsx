'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface Candidate {
  id: string;
  name: string;
  conf: number;
  why: string;
  itemCount: number;
  cardCount: number;
}

/**
 * 低置信度类别确认（设计稿 04）
 * ---------------------------------------------------------------------------
 * ★ 每个候选都必须带具体理由，而不是只有一个百分比 ★
 * 「62%」不能帮用户做决定，「正文大量出现『提前批』『简历投递』，
 * 与该类别既有的时间线条目主题一致」才能。置信度是排序依据，
 * 理由才是决策依据。
 *
 * ★ 系统既不自动新建类别，也不强行归入最相近的一类 ★
 * 两者都是替用户做了他没授权的决定。低于阈值就交回给人 ——
 * 这是「AI 判断可疑时交回人」在这一屏的具体形态。
 */
export function ClassifyForm({
  cardId,
  candidates,
  categories,
}: {
  cardId: string;
  candidates: Candidate[];
  categories: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<string | null>(candidates[0]?.id ?? null);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [newName, setNewName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 候选之外的类别，供「都不对」时选择
  const others = categories.filter((c) => !candidates.some((cd) => cd.id === c.id));

  async function submit(): Promise<void> {
    setError(null);
    setPending(true);
    try {
      const payload =
        mode === 'new'
          ? { newCategoryName: newName.trim() }
          : { categoryId: picked };

      const res = await fetch(`/api/cards/${cardId}/confirm-category`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as { ok: boolean; message?: string };
      if (!res.ok || !body.ok) {
        setError(body.message ?? '确认失败');
        return;
      }
      router.push(`/cards/${cardId}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '网络错误');
    } finally {
      setPending(false);
    }
  }

  const canSubmit =
    mode === 'new' ? newName.trim().length >= 2 : picked !== null;

  return (
    <>
      <div className="cands">
        <div className="cands__head">
          <span className="klipp-label">AI 候选类别</span>
          <div className="cands__spacer" />
          <span className="u-meta">按置信度排序</span>
        </div>

        {candidates.map((c) => {
          const on = mode === 'existing' && picked === c.id;
          return (
            <button
              className={`cand${on ? ' is-on' : ''}`}
              type="button"
              key={c.id}
              onClick={() => {
                setMode('existing');
                setPicked(c.id);
              }}
              aria-pressed={on}
            >
              <span className="cand__radio" aria-hidden>
                {on ? <span className="cand__dot" /> : null}
              </span>
              <span className="cand__body">
                <span className="cand__top">
                  <span className="cand__name">{c.name}</span>
                  <ConfBar value={c.conf} />
                </span>
                <span className="cand__stats">
                  已有 <span className="klipp-num">{c.itemCount}</span> 条知识 ·{' '}
                  <span className="klipp-num">{c.cardCount}</span> 张来源卡片
                </span>
                {/* ★ 理由才是决策依据 ★ */}
                <span className="cand__why">{c.why}</span>
              </span>
            </button>
          );
        })}

        {/* 候选都不对时可选其他既有类别 */}
        {others.length > 0 ? (
          <div className="cands__other">
            <span className="u-meta">候选都不合适？选一个已有类别：</span>
            <div className="cands__chips">
              {others.map((c) => (
                <button
                  className={`filterchip${mode === 'existing' && picked === c.id ? ' is-on' : ''}`}
                  type="button"
                  key={c.id}
                  onClick={() => {
                    setMode('existing');
                    setPicked(c.id);
                  }}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* 新建类别 */}
        <div className={`cands__new${mode === 'new' ? ' is-on' : ''}`}>
          <button
            className="cands__newtoggle"
            type="button"
            onClick={() => setMode(mode === 'new' ? 'existing' : 'new')}
            aria-pressed={mode === 'new'}
          >
            <span className="cand__radio" aria-hidden>
              {mode === 'new' ? <span className="cand__dot" /> : null}
            </span>
            或新建一个类别
          </button>
          {mode === 'new' ? (
            <input
              className="input"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新类别名称，例如「2027 秋招 · AI 产品 / Infra」"
              aria-label="新类别名称"
              autoFocus
            />
          ) : null}
        </div>
      </div>

      <div className="classify__foot">
        {/* ★ 确认类别会重新生成三类标签 ★
            标签必须受类别语境约束，所以不能沿用确认前的推荐结果。
            这件事必须提前说，否则用户会以为自己的标签被无故改掉了。 */}
        <p className="classify__note">
          确认类别后，三类二级标签（主题对象 / 知识形态 / 使用场景）会基于新类别重新生成——标签必须受类别语境约束，因此不能沿用确认前的推荐结果。
        </p>
        <p className="classify__note classify__note--quiet">
          暂不确认时，卡片保留在收件箱的「待我处理」中，正文与快照已完整保存，不会丢失。
        </p>

        {error ? (
          <p className="classify__err" role="status">
            {error}
          </p>
        ) : null}

        <div className="classify__acts">
          <button
            className="btn btn--primary"
            type="button"
            onClick={() => void submit()}
            disabled={pending || !canSubmit}
          >
            {pending ? '确认中…' : '确认类别并生成标签'}
          </button>
          <button
            className="btn btn--quiet"
            type="button"
            onClick={() => router.push(`/cards/${cardId}`)}
            disabled={pending}
          >
            暂不确认
          </button>
        </div>
      </div>
    </>
  );
}

function ConfBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const level = pct >= 80 ? 'high' : pct >= 55 ? 'mid' : 'low';
  return (
    <span className={`conf conf--${level}`}>
      <span className="conf__pct">{pct}%</span>
      <span className="conf__track">
        <span className="conf__fill" style={{ width: `${pct}%`, display: 'block' }} />
      </span>
    </span>
  );
}
