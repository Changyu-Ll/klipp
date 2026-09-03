'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * 抽屉外壳
 * ---------------------------------------------------------------------------
 * 只负责三件浏览器行为：Esc 关闭、点遮罩关闭、打开时锁背景滚动。
 * 内容全部由服务端组件渲染并作为 children 传入 —— 详情数据没有交互性，
 * 没必要为了这层壳把整页变成客户端组件。
 *
 * ★ 关闭是 router.back() 而非硬跳 / ★
 * 从搜索结果或知识库点进来的用户，关闭后应该回到他来的地方，
 * 而不是被扔回工作台。只有直接输入 URL 进来（没有历史）时才回工作台。
 */
export function DrawerShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();

  function close(): void {
    // history.length <= 2 说明是直接打开的，没有可回退的站内页面
    if (window.history.length > 2) router.back();
    else router.push('/');
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') close();
    }
    document.addEventListener('keydown', onKey);

    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <button className="scrim" type="button" onClick={close} aria-label="关闭详情" />
      <aside className="drawer" aria-label="卡片详情" role="dialog" aria-modal="true">
        {children}
      </aside>
    </>
  );
}

/** 关闭按钮。与 DrawerShell 共用同一套关闭逻辑。 */
export function DrawerClose() {
  const router = useRouter();
  return (
    <button
      className="drawer__close"
      type="button"
      title="关闭（Esc）"
      aria-label="关闭"
      onClick={() => {
        if (window.history.length > 2) router.back();
        else router.push('/');
      }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}
