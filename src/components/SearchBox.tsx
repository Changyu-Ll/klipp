'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';

import type { SearchHit, SearchKind, SearchResult } from '@/queries/search';

const KIND_LABEL: Record<SearchKind, string> = {
  card: '卡片',
  chunk: '正文段落',
  block: '知识条目',
};

/**
 * 搜索框与结果
 * ---------------------------------------------------------------------------
 * ★ 命中片段里的查询词高亮 ★
 * 不用 dangerouslySetInnerHTML —— 把用户输入拼进 HTML 是 XSS 的经典入口。
 * 改成按位置切分成 React 节点数组，安全且效果相同。
 */
export function SearchBox({ initial }: { initial: SearchResult | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [result, setResult] = useState<SearchResult | null>(initial);
  const [kinds, setKinds] = useState<Set<SearchKind>>(new Set(['card', 'chunk', 'block']));
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* 输入防抖 300ms。搜索是只读操作不消耗配额，但每次按键都发请求
     会让数据库白做无用功，而且结果闪烁反而更难用。 */
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const query = q.trim();

    if (query === '') {
      setResult(null);
      return;
    }

    timer.current = setTimeout(() => {
      void (async () => {
        setLoading(true);
        try {
          const kindsParam = [...kinds].join(',');
          const res = await fetch(
            `/api/search?q=${encodeURIComponent(query)}&kinds=${kindsParam}&limit=40`,
          );
          const body = (await res.json()) as SearchResult & { ok: boolean };
          if (body.ok) setResult(body);
        } finally {
          setLoading(false);
        }
      })();
    }, 300);

    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [q, kinds]);

  // URL 同步，让搜索结果可分享、可后退
  useEffect(() => {
    const query = q.trim();
    startTransition(() => {
      router.replace(query === '' ? '/search' : `/search?q=${encodeURIComponent(query)}`, {
        scroll: false,
      });
    });
  }, [q, router]);

  function toggleKind(k: SearchKind): void {
    setKinds((prev) => {
      const next = new Set(prev);
      if (next.has(k)) {
        // 不允许全部取消 —— 那样结果永远为空，是个死状态
        if (next.size > 1) next.delete(k);
      } else {
        next.add(k);
      }
      return next;
    });
  }

  return (
    <>
      <div className="searchbar">
        <svg
          className="searchbar__icon"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          aria-hidden
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.6-3.6" />
        </svg>
        <input
          className="searchbar__input"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索标题、摘要、正文段落与知识条目…"
          aria-label="搜索"
          autoFocus
        />
        {loading || pending ? <span className="searchbar__status">检索中…</span> : null}
      </div>

      <div className="searchfilters" role="group" aria-label="结果类型筛选">
        {(['card', 'chunk', 'block'] as SearchKind[]).map((k) => (
          <button
            className={`filterchip${kinds.has(k) ? ' is-on' : ''}`}
            type="button"
            key={k}
            onClick={() => toggleKind(k)}
            aria-pressed={kinds.has(k)}
          >
            {KIND_LABEL[k]}
            {result ? <span className="filterchip__n">{result.counts[k]}</span> : null}
          </button>
        ))}
      </div>

      {/* ★ 如实告知检索能力的边界 ★
          不说清楚的话，用户会以为这是语义搜索，然后困惑于搜不到近义词。 */}
      {result && result.hits.length > 0 ? (
        <p className="searchnote">
          {result.counts.total} 条结果 · {result.elapsedMs}ms · {result.limitations.note}
        </p>
      ) : null}

      {result?.tooShort ? (
        <p className="searchempty">
          查询词太短。中文请输入至少 2 个字，英文至少 3 个字母 —— 更短的词会匹配到过多无关内容。
        </p>
      ) : null}

      {result && !result.tooShort && result.hits.length === 0 ? (
        <div className="searchempty">
          <p>没有找到「{result.query}」。</p>
          <p className="searchempty__hint">{result.limitations.detail}</p>
        </div>
      ) : null}

      {result && result.hits.length > 0 ? (
        <ul className="hits">
          {result.hits.map((h) => (
            <HitRow hit={h} query={result.query} key={`${h.kind}-${h.id}`} />
          ))}
        </ul>
      ) : null}

      {result === null && q.trim() === '' ? (
        <div className="searchempty">
          <p>输入关键词开始检索。</p>
          <p className="searchempty__hint">
            会同时搜索卡片标题与摘要、正文段落、以及知识库里的知识条目。命中正文时能直接跳到对应段落。
          </p>
        </div>
      ) : null}
    </>
  );
}

/** 高亮命中词。按位置切分成节点数组，不拼 HTML —— 避免 XSS。 */
function highlight(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (q === '') return text;

  const lower = text.toLowerCase();
  const lq = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let at = 0;
  let key = 0;

  for (;;) {
    const i = lower.indexOf(lq, at);
    if (i < 0) break;
    if (i > at) parts.push(text.slice(at, i));
    parts.push(
      <mark className="hl" key={key++}>
        {text.slice(i, i + q.length)}
      </mark>,
    );
    at = i + q.length;
    // 防御：查询串为空时会死循环
    if (q.length === 0) break;
  }

  if (parts.length === 0) return text;
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

function HitRow({ hit, query }: { hit: SearchHit; query: string }) {
  const href =
    hit.kind === 'block'
      ? `/kb/${hit.kbId}#s-core`
      : hit.chunkIndex !== null
        ? `/cards/${hit.cardId}#chunk-${hit.chunkIndex}`
        : `/cards/${hit.cardId}`;

  return (
    <li className="hit">
      <Link className="hit__link" href={href}>
        <div className="hit__top">
          <span className={`hit__kind hit__kind--${hit.kind}`}>{KIND_LABEL[hit.kind]}</span>
          <span className="hit__title">{highlight(hit.title, query)}</span>
          <div className="hit__spacer" />
          <span className="hit__where">{hit.where}</span>
        </div>
        <p className="hit__snippet">{highlight(hit.snippet, query)}</p>
        <div className="hit__foot">
          {hit.kbName ? <span className="hit__meta">{hit.kbName}</span> : null}
          {hit.site ? <span className="hit__meta">{hit.site}</span> : null}
          <div className="hit__spacer" />
          {/* ★ 去掉了相关度分数 ★
              它原本显示 100/90/50，title 里还写着「仅用于排序，不代表答案质量」——
              既然明知对用户没有意义，就不该占据一个视觉位置，
              而且数字天然显得权威，会被误读成「这条答案的可信度」。
              排序本身已经表达了相关度，不需要再把内部分值暴露出来。

              段落号是真正有用的：它说明这条结果能定位到原文哪一段。 */}
          {hit.chunkIndex !== null ? (
            <span className="hit__para">¶{hit.chunkIndex}</span>
          ) : null}
        </div>
      </Link>
    </li>
  );
}
