'use client';

import { useEffect, useState } from 'react';

interface TocItem {
  id: string;
  label: string;
  count: number | null;
}

/**
 * 锚点导航
 * ---------------------------------------------------------------------------
 * 用 IntersectionObserver 而不是 scroll 事件同步高亮：
 * scroll 事件在每一帧都触发，需要自己节流；IO 只在跨越阈值时回调，
 * 而且不阻塞主线程。设计稿里的原型用的是 scroll，那是静态演示图的写法。
 *
 * 阈值取 -45% / -55%：让「当前章节」在视口中上部就切换，
 * 符合阅读时视线落点在屏幕上三分之一的习惯。
 */
export function KbToc({ items }: { items: TocItem[] }) {
  const [active, setActive] = useState(items[0]?.id ?? '');

  useEffect(() => {
    const sections = items
      .map((i) => document.getElementById(i.id))
      .filter((el): el is HTMLElement => el !== null);
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // 可能同时有多个 section 在区间内，取最靠上的那个
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActive(visible[0].target.id);
      },
      { rootMargin: '-45% 0px -55% 0px' },
    );

    for (const el of sections) observer.observe(el);
    return () => observer.disconnect();
  }, [items]);

  return (
    <>
      {items.map((item) => (
        <a
          className={`toc__link${active === item.id ? ' is-active' : ''}`}
          href={`#${item.id}`}
          key={item.id}
          {...(active === item.id ? { 'aria-current': 'true' as const } : {})}
        >
          {item.label}
          {item.count !== null ? <span className="toc__n">{item.count}</span> : null}
        </a>
      ))}
    </>
  );
}
