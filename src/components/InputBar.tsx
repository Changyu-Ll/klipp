'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';

import { normalizeUrl } from '@/lib/url';

interface InputBarProps {
  todayCount: number;
}

interface PendingItem {
  key: string;
  input: string;
  note: string;
  kind: 'info' | 'error';
}

/**
 * 顶部链接输入区
 * ---------------------------------------------------------------------------
 * 三条硬约束：
 *
 * 1. 宽度仅跨左栏（--size-inputbar-width），不跨全屏。
 *    跨全屏会读作「全站搜索框」，而它的语义是「往左栏这条流里投递」。
 *
 * 2. ★ 提交后输入框必须保持可用可回车，绝不 disabled ★
 *    连粘 3 条允许并行。一旦给输入框加 disabled，「并行」就被实现成了串行，
 *    而 klipp-store.js §3 明确写了「绝不排队串行」。
 *    所以这里没有 isSubmitting 之类的全局忙标志 —— 每次提交是独立的 async 任务。
 *
 * 3. 前端也做一次 URL 规范化，但只为即时反馈。
 *    后端会再校验一次，SSRF 防护完全在服务端 —— 前端校验不可信，
 *    请求可以绕过界面直接打 API。
 */
export function InputBar({ todayCount }: InputBarProps) {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [pending, setPending] = useState<PendingItem[]>([]);
  const seq = useRef(0);

  const setNote = useCallback((key: string, note: string, kind: PendingItem['kind']) => {
    setPending((prev) => prev.map((p) => (p.key === key ? { ...p, note, kind } : p)));
  }, []);

  const drop = useCallback((key: string, delay = 4000) => {
    window.setTimeout(() => {
      setPending((prev) => prev.filter((p) => p.key !== key));
    }, delay);
  }, []);

  /**
   * 驱动链路：POST /api/cards → POST /api/cards/[id]/fetch → …
   *
   * 由客户端逐步驱动而非服务端后台跑，是为了两条部署轨道行为一致 ——
   * Vercel 上没有常驻 worker（§4.1.1 第 3 条），Docker 里有也不该用，
   * 否则两边的失败恢复路径会不同。每一步都是独立可重试的端点，
   * 中途关掉页面的卡片会停在可恢复状态，由「重试」接手。
   */
  const run = useCallback(
    async (raw: string, key: string) => {
      try {
        const createRes = await fetch('/api/cards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: raw }),
        });
        const created = (await createRes.json()) as {
          ok: boolean;
          cardId?: string;
          duplicated?: boolean;
          message?: string;
          nextStep?: string | null;
        };

        if (!created.ok || !created.cardId) {
          setNote(key, created.message ?? '创建失败', 'error');
          drop(key, 8000);
          return;
        }

        if (created.duplicated) {
          setNote(key, '这个链接已经存过了，已置顶', 'info');
          router.refresh();
          drop(key);
          return;
        }

        setNote(key, '正在抓取正文…', 'info');
        router.refresh();

        const fetchRes = await fetch(`/api/cards/${created.cardId}/fetch`, { method: 'POST' });
        const fetched = (await fetchRes.json()) as {
          ok: boolean;
          title?: string;
          contentLength?: number;
          chunkCount?: number;
          nextStep?: string | null;
          failure?: { label: string; retryable: boolean } | null;
          message?: string;
        };

        if (!fetchRes.ok || !fetched.ok) {
          setNote(key, fetched.message ?? '抓取步骤执行失败', 'error');
          router.refresh();
          drop(key, 8000);
          return;
        }

        if (fetched.failure) {
          // 失败也是被正确处理的结果：字段已保留、失败码已记录。
          // 界面如实说明，并提示可以手工粘贴正文兜底。
          setNote(
            key,
            `解析失败 · ${fetched.failure.label}${fetched.failure.retryable ? '（可重试）' : '（可手工粘贴正文）'}`,
            'error',
          );
          router.refresh();
          drop(key, 8000);
          return;
        }

        setNote(
          key,
          `已抓到正文 ${fetched.contentLength ?? 0} 字 / ${fetched.chunkCount ?? 0} 段`,
          'info',
        );
        router.refresh();

        if (fetched.nextStep !== 'analyze') {
          // AI 未配置 —— 如实告知而不是留一个转圈的假进度
          setNote(key, `已抓到正文 ${fetched.contentLength ?? 0} 字 · 未配置 AI，跳过分析`, 'info');
          drop(key, 6000);
          return;
        }

        /* ---- AI 分析 -------------------------------------------------- */
        setNote(key, '正在生成摘要与标签…', 'info');
        const analyzeRes = await fetch(`/api/cards/${created.cardId}/analyze`, { method: 'POST' });
        const analyzed = (await analyzeRes.json()) as {
          ok: boolean;
          summaryShort?: string;
          route?: string;
          categoryConf?: number;
          nextStep?: string | null;
          insufficient?: boolean;
          insufficientReason?: string | null;
          failure?: { label: string; message: string; retryable: boolean } | null;
          message?: string;
        };

        if (!analyzeRes.ok || !analyzed.ok) {
          setNote(key, analyzed.message ?? 'AI 分析失败', 'error');
          router.refresh();
          drop(key, 8000);
          return;
        }

        if (analyzed.failure) {
          // AI 失败但正文还在，可单独重试 AI 步骤
          setNote(key, `${analyzed.failure.label}（正文已保留，可重试 AI 步骤）`, 'error');
          router.refresh();
          drop(key, 8000);
          return;
        }

        if (analyzed.insufficient) {
          // 证据不足时不补写事实，如实呈现
          setNote(key, `正文证据不足：${analyzed.insufficientReason ?? '不足以总结'}`, 'error');
          router.refresh();
          drop(key, 8000);
          return;
        }

        if (analyzed.route === 'need_user_choice') {
          const pct = Math.round((analyzed.categoryConf ?? 0) * 100);
          setNote(key, `置信度仅 ${pct}%，需要你确认类别`, 'error');
          router.refresh();
          drop(key, 9000);
          return;
        }

        setNote(key, `已分析完成 · ${analyzed.summaryShort ?? ''}`.slice(0, 60), 'info');
        router.refresh();

        if (analyzed.nextStep !== 'integrate') {
          drop(key, 6000);
          return;
        }

        /* ---- 知识库增量判定与写入（差异化核心）---------------------- */
        setNote(key, '正在判定对知识库的影响…', 'info');
        const intRes = await fetch(`/api/cards/${created.cardId}/integrate`, { method: 'POST' });
        const integrated = (await intRes.json()) as {
          ok: boolean;
          impact?: string;
          kbName?: string;
          reason?: string;
          relatedBlockTitle?: string | null;
          versionBefore?: number;
          versionAfter?: number;
          itemCountBefore?: number;
          itemCountAfter?: number;
          disputeId?: string | null;
          silent?: boolean;
          skippedLocked?: string | null;
          failure?: { label: string; message: string; retryable: boolean } | null;
          message?: string;
        };

        if (!intRes.ok || !integrated.ok) {
          setNote(key, integrated.message ?? '知识库写入失败', 'error');
          router.refresh();
          drop(key, 8000);
          return;
        }

        if (integrated.failure) {
          setNote(key, `${integrated.failure.label}（知识库未改动，可重试）`, 'error');
          router.refresh();
          drop(key, 9000);
          return;
        }

        // 界面上写的变化必须是真的发生过的 —— 这里的文案全部来自后端返回的实际前后值
        let note: string;
        if (integrated.impact === 'CONFLICT') {
          note = `与既有结论冲突，待你裁定 · ${integrated.kbName}`;
        } else if (integrated.skippedLocked) {
          note = `目标知识块「${integrated.skippedLocked}」已锁定，AI 未覆盖`;
        } else if (integrated.silent) {
          note = `${integrated.impact} · 未改动知识库（可在静默日志中查看理由）`;
        } else {
          const delta = (integrated.itemCountAfter ?? 0) - (integrated.itemCountBefore ?? 0);
          note =
            `${integrated.kbName} v${integrated.versionBefore}→v${integrated.versionAfter}` +
            (delta > 0 ? ` · 条目 ${integrated.itemCountBefore}→${integrated.itemCountAfter}` : ' · 补充既有条目');
        }
        setNote(key, note, integrated.impact === 'CONFLICT' ? 'error' : 'info');
        router.refresh();
        drop(key, 8000);
      } catch (error) {
        setNote(key, error instanceof Error ? error.message : '网络错误', 'error');
        drop(key, 8000);
      }
    },
    [drop, router, setNote],
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const raw = value.trim();

    // 前端预校验：只为省一次往返，不承担安全职责
    const norm = normalizeUrl(raw);
    if (!norm.ok) {
      seq.current += 1;
      const key = `err-${seq.current}`;
      setPending((prev) => [...prev, { key, input: raw, note: norm.reason, kind: 'error' }]);
      drop(key, 5000);
      return;
    }

    seq.current += 1;
    const key = `job-${seq.current}`;
    setPending((prev) => [...prev, { key, input: norm.site, note: '已提交', kind: 'info' }]);

    // 清空输入框但不禁用它 —— 用户可以立刻粘下一条，多条并行
    setValue('');
    void run(raw, key);
  }

  return (
    <>
      <form className="inputbar" onSubmit={handleSubmit}>
        <label className="sr" htmlFor="klipp-url-input">
          粘贴链接
        </label>
        <input
          id="klipp-url-input"
          className="input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="粘贴链接，回车即存"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="inputbar__count">
          <span className="klipp-num">{todayCount}</span>
          <span className="u-meta">/ 今日已存</span>
        </div>
      </form>

      {pending.length > 0 ? (
        <ul className="submitlog" aria-live="polite">
          {pending.map((p) => (
            <li className={`submitlog__row${p.kind === 'error' ? ' is-error' : ''}`} key={p.key}>
              <span className="submitlog__site">{p.input || '输入'}</span>
              <span className="submitlog__note">{p.note}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
