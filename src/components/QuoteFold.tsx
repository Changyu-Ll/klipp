'use client';

import { useState } from 'react';

/**
 * 可折叠原文引用
 * ---------------------------------------------------------------------------
 * 默认展开（与设计稿一致）。
 *
 * 为什么默认展开：引文是裁定的依据，折叠起来等于要求用户多点一次才能看到
 * 判断所需的证据。折叠能力保留是为了长引文占位过多时可以收起，
 * 不是为了默认藏起来。
 */
export function QuoteFold({ label, quote }: { label: string; quote: string }) {
  const [open, setOpen] = useState(true);

  return (
    <div className={`quote-fold${open ? ' is-open' : ''}`}>
      <button
        className="quote-fold__btn"
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <svg
          className="quote-fold__caret"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
        {label}
      </button>
      <div className="quote-fold__panel">
        <blockquote className="e-quote quote-fold__quote">{quote}</blockquote>
      </div>
    </div>
  );
}
