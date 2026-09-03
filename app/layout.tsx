import type { Metadata, Viewport } from 'next';

import './globals.css';

export const metadata: Metadata = {
  title: 'Klipp · 让每个链接把知识库补得更完整',
  description:
    '每保存一个链接，不只是多一张卡片，而是让一个类别知识库变得更完整。新收藏会被判定为对既有知识的新增、补充、冲突、重复或忽略，并真实写入对应类别的知识库，产生可回溯的版本。',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <a className="skip-link" href="#main">
          跳到主内容
        </a>
        {children}
      </body>
    </html>
  );
}
