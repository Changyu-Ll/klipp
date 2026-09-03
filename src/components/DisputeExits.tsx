'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { RESOLUTION, type Resolution } from '@/lib/constants';

interface ExitData {
  key: Resolution;
  label: string;
  description: string;
  effects: string[];
  recommended: boolean;
  newBlock: { section: string; title: string; body: string } | null;
  resultingVersion: number | null;
}

interface Props {
  disputeId: string;
  kbId: string;
  exits: ExitData[];
  deferNote: string;
  resolved: boolean;
  resolutionLabel: string | null;
}

interface Outcome {
  ok: boolean;
  resolutionLabel?: string;
  versionBefore?: number;
  versionAfter?: number;
  versionCreated?: boolean;
  itemCountBefore?: number;
  itemCountAfter?: number;
  archivedBlockTitle?: string | null;
  addedBlockTitle?: string | null;
  unreadCountAfter?: number;
  staysInDisputeArea?: boolean;
  note?: string;
  message?: string;
}

/**
 * 裁定出口
 * ---------------------------------------------------------------------------
 * ★ 三个出口视觉与权重必须相等 ★
 * 等宽由 CSS 的 grid-template-columns: repeat(3, 1fr) 保证；
 * 推荐项只加 2px 描边（.is-recommended），不改底色、不改尺寸、不改字号。
 * 一旦推荐项在视觉上更重，「三个出口权重相等，可任选」就成了假话，
 * 用户会把它读成「系统已经替我选好了」。
 *
 * 推荐项排在第三位而不是第一位 —— 排第一会读作默认选项。
 *
 * ★ 暂不决定是弱化出口，不在三列里 ★
 * 它在下方独立一行、用 btn--quiet。弱化不等于隐藏：
 * 它必须存在，因为「还没想清楚」是真实且合理的状态。
 */
export function DisputeExits({
  disputeId,
  kbId,
  exits,
  deferNote,
  resolved,
  resolutionLabel,
}: Props) {
  const router = useRouter();
  const [pending, setPending] = useState<Resolution | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 预览哪个出口的写入内容。默认展示推荐项 —— 与设计稿一致。
  const [previewKey, setPreviewKey] = useState<Resolution>(
    exits.find((e) => e.recommended)?.key ?? exits[0]?.key ?? RESOLUTION.COEXIST,
  );

  const preview = exits.find((e) => e.key === previewKey) ?? null;

  async function choose(resolution: Resolution): Promise<void> {
    setPending(resolution);
    setError(null);
    try {
      const res = await fetch(`/api/disputes/${disputeId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution }),
      });
      const body = (await res.json()) as Outcome;
      if (!res.ok || !body.ok) {
        setError(body.message ?? '裁定失败');
        return;
      }
      setOutcome(body);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '网络错误');
    } finally {
      setPending(null);
    }
  }

  async function undo(): Promise<void> {
    setPending(RESOLUTION.DEFER);
    try {
      const res = await fetch(`/api/disputes/${disputeId}/resolve`, { method: 'DELETE' });
      const body = (await res.json()) as Outcome;
      if (res.ok && body.ok) {
        setOutcome(null);
        router.refresh();
      } else {
        setError(body.message ?? '撤销失败');
      }
    } finally {
      setPending(null);
    }
  }

  /* ---- 已裁定：显示实际后果 + 撤销入口 ------------------------------- */
  if (outcome || resolved) {
    return (
      <section className="exits" aria-label="裁定结果">
        <div className="exits__head">
          <span className="klipp-label">裁定结果</span>
          <div className="exits__head-spacer" />
          <span className="u-meta">已裁定</span>
        </div>

        <div className="outcome">
          <div className="outcome__head">
            <span className="chip chip--add">
              {outcome?.resolutionLabel ?? resolutionLabel ?? '已裁定'}
            </span>
            <div className="outcome__head-spacer" />
            {outcome?.versionCreated === false ? (
              <span className="u-meta">知识库内容未变，未产生新版本</span>
            ) : outcome ? (
              <span className="u-meta klipp-num">
                v{outcome.versionBefore} → v{outcome.versionAfter}
              </span>
            ) : null}
          </div>

          {outcome ? (
            <div className="outcome__body">
              <p className="e-body">{outcome.note}</p>
              <ul className="outcome__facts">
                <li>
                  <span className="klipp-label">条目数</span>
                  <span className="klipp-num">
                    {outcome.itemCountBefore} → {outcome.itemCountAfter}
                  </span>
                </li>
                {outcome.addedBlockTitle ? (
                  <li>
                    <span className="klipp-label">新增</span>
                    <span>{outcome.addedBlockTitle}</span>
                  </li>
                ) : null}
                {outcome.archivedBlockTitle ? (
                  <li>
                    <span className="klipp-label">归档</span>
                    <span>{outcome.archivedBlockTitle}</span>
                  </li>
                ) : null}
                <li>
                  <span className="klipp-label">待裁定提醒</span>
                  <span className="klipp-num">{outcome.unreadCountAfter}</span>
                </li>
                <li>
                  <span className="klipp-label">分歧区</span>
                  <span>{outcome.staysInDisputeArea ? '仍保留可查' : '已移出'}</span>
                </li>
              </ul>
            </div>
          ) : null}

          <div className="outcome__acts">
            <a className="btn btn--primary btn--sm" href={`/kb/${kbId}`}>
              在知识库中查看
            </a>
            <button className="btn btn--secondary btn--sm" type="button" onClick={() => void undo()}>
              撤销裁定
            </button>
          </div>
        </div>
      </section>
    );
  }

  /* ---- 未裁定：三个等权出口 + 弱化的暂不决定 ------------------------- */
  return (
    <>
      <section className="exits" aria-label="裁定出口">
        <div className="exits__head">
          <span className="klipp-label">裁定出口</span>
          <div className="exits__head-spacer" />
          <span className="u-meta">三个出口权重相等，可任选</span>
        </div>

        <div className="exits__grid" role="group" aria-label="三个裁定出口">
          {exits.map((exit) => (
            <button
              className={`exit${exit.recommended ? ' is-recommended' : ''}${previewKey === exit.key ? ' is-previewing' : ''}`}
              type="button"
              key={exit.key}
              onClick={() => void choose(exit.key)}
              onMouseEnter={() => setPreviewKey(exit.key)}
              onFocus={() => setPreviewKey(exit.key)}
              disabled={pending !== null}
              aria-describedby={`exit-effect-${exit.key}`}
            >
              <div className="exit__top">
                <span className="exit__name">{exit.label}</span>
                {exit.recommended ? <span className="chip chip--add">推荐</span> : null}
              </div>
              <span className="exit__desc">{exit.description}</span>
              <span className="exit__effect" id={`exit-effect-${exit.key}`}>
                {exit.effects.map((line, i) => (
                  <span key={i}>
                    {line}
                    {i < exit.effects.length - 1 ? <br /> : null}
                  </span>
                ))}
              </span>
              {pending === exit.key ? <span className="exit__pending">正在写入…</span> : null}
            </button>
          ))}
        </div>

        {error ? (
          <p className="exits__error" role="status">
            {error}
          </p>
        ) : null}

        {/* 写入预览：所见即所得 —— 点下去写入的就是这里显示的内容 */}
        {preview?.newBlock ? (
          <div className="preview">
            <div className="preview__head">
              <span className="klipp-label">选择「{preview.label}」后将写入知识库的内容</span>
              <div className="preview__head-spacer" />
              <span className="chip chip--add">ADD ×1</span>
            </div>
            <div className="preview__body klipp-col-editorial is-fullpage">
              <h3 className="e-h3" style={{ marginBlockStart: 0 }}>
                {preview.newBlock.title}
              </h3>
              <p className="e-body">{preview.newBlock.body}</p>
              <p className="e-meta">
                将写入「{preview.newBlock.section}」区
                {preview.resultingVersion ? ` · 产生 v${preview.resultingVersion}` : ''}
              </p>
            </div>
          </div>
        ) : preview ? (
          <div className="preview preview--empty">
            <div className="preview__head">
              <span className="klipp-label">选择「{preview.label}」的结果</span>
            </div>
            <div className="preview__body">
              <p className="e-body">
                不会写入新的知识块，知识库内容与版本号都不变。新证据会保留在「分歧与待验证」区并标注为未采纳。
              </p>
            </div>
          </div>
        ) : null}
      </section>

      {/* 暂不决定：弱化但不隐藏 */}
      <div className="defer">
        <p className="defer__note">{deferNote}</p>
        <button
          className="btn btn--quiet"
          type="button"
          onClick={() => void choose(RESOLUTION.DEFER)}
          disabled={pending !== null}
        >
          暂不决定
        </button>
      </div>
    </>
  );
}
