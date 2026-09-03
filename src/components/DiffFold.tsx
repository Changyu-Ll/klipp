'use client';

import { useState } from 'react';

/**
 * 折叠的未变更段
 * ---------------------------------------------------------------------------
 * 默认折叠，与设计稿一致。
 *
 * 为什么这里默认折叠而裁定屏的引文默认展开：两者的用途不同。
 * diff 页要回答「这一版改了什么」，未变更的内容是噪音；
 * 裁定屏的引文是做判断的依据，藏起来就要多点一次。
 * 折叠策略跟着「用户此刻在做什么决定」走，不是统一风格。
 */
export function DiffFold({ section, titles }: { section: string; titles: string[] }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        className="fold"
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <svg
          className={`fold__caret${open ? ' is-open' : ''}`}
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
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span className="fold__t">
          … {titles.length} 段未变更（{section}）
        </span>
      </button>
      {open ? (
        <ul className="fold__list">
          {titles.map((t) => (
            <li className="fold__item" key={t}>
              {t}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
