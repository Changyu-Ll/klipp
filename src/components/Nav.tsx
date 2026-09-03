import Link from 'next/link';

import {
  IconHistory,
  IconKnowledge,
  IconScales,
  IconSearch,
  IconTrash,
  IconWorkbench,
} from './Icons';

/**
 * 主导航
 * ---------------------------------------------------------------------------
 * ★ v2：从纯图标栏改为带文字标签 ★
 * 六个入口靠图标记不住 —— 「天平」是待裁定还是权衡？「时钟」是历史还是定时？
 * 图标栏适合功能少且极常用的场景，这里不是。
 *
 * 同时加了知识库快捷入口：知识库是这个产品的主角，
 * 每次都要先进列表页再点进去是多余的一跳。
 */

interface KbShortcut {
  id: string;
  name: string;
  /** 未裁定分歧数，>0 挂角标 */
  unread: number;
  /** 类别色点。四个类别各自一色，帮助建立空间记忆 */
  hue: string;
}

interface NavProps {
  active: 'workbench' | 'knowledge' | 'disputes' | 'history' | 'search' | 'trash';
  /**
   * 待裁定总数。>0 时挂未读角标 —— 全站唯一的全圆形状。
   *
   * 可选是为了「数据库未初始化」这类空态：那时还没有 userId，
   * 所有计数必然是 0，逼调用方传一堆 0 只是噪音。
   */
  unreadCount?: number;
  /** 知识库快捷入口。为空则不显示该分组 */
  kbs?: KbShortcut[];
  /** 知识库总数，显示在「知识库」入口右侧 */
  kbCount?: number;
  trashCount?: number;
}

const ITEMS = [
  { key: 'workbench', href: '/', title: '工作台', Icon: IconWorkbench },
  { key: 'knowledge', href: '/kb', title: '知识库', Icon: IconKnowledge },
  { key: 'disputes', href: '/disputes', title: '待裁定', Icon: IconScales },
  { key: 'history', href: '/versions', title: '版本历史', Icon: IconHistory },
  { key: 'search', href: '/search', title: '搜索', Icon: IconSearch },
] as const;

/* 类别色点用四个可区分色相。不复用判定色（ADD 绿 / CONFLICT 琥珀）——
   那会让「这个知识库」和「这是新增」共享颜色语义。 */
const HUES = ['var(--c-indigo-400)', 'var(--c-blue-400)', 'var(--c-green-400)', '#8B5CF6'];

export function Nav({ active, unreadCount = 0, kbs = [], kbCount, trashCount }: NavProps) {
  return (
    <nav className="nav" aria-label="主导航">
      <div className="nav__brand">
        <div className="nav__logo" aria-hidden>
          K
        </div>
        <span className="nav__wordmark">Klipp</span>
      </div>

      {ITEMS.map(({ key, href, title, Icon }) => {
        const isActive = key === active;
        const showCount = key === 'knowledge' && kbCount !== undefined && kbCount > 0;
        return (
          <Link
            key={key}
            className={`nav__item${isActive ? ' is-active' : ''}`}
            href={href}
            title={title}
            {...(isActive ? { 'aria-current': 'page' as const } : {})}
          >
            <Icon />
            <span className="nav__label">{title}</span>
            {key === 'disputes' && unreadCount > 0 ? (
              <span className="badge-unread nav__badge">
                {unreadCount}
                <span className="sr">条待裁定</span>
              </span>
            ) : showCount ? (
              <span className="nav__n">{kbCount}</span>
            ) : null}
          </Link>
        );
      })}

      {kbs.length > 0 ? (
        <>
          <div className="nav__sec">知识库</div>
          {kbs.map((kb, i) => (
            <Link
              className="nav__item"
              href={`/kb/${kb.id}`}
              key={kb.id}
              title={kb.name}
            >
              <span
                className="nav__dot"
                style={{ background: HUES[i % HUES.length] }}
                aria-hidden
              />
              <span className="nav__label">{kb.name}</span>
              {kb.unread > 0 ? (
                <span className="badge-unread nav__badge">
                  {kb.unread}
                  <span className="sr">条待裁定</span>
                </span>
              ) : null}
            </Link>
          ))}
        </>
      ) : null}

      <div className="nav__spacer" />

      <Link
        className={`nav__item${active === 'trash' ? ' is-active' : ''}`}
        href="/trash"
        title="回收站"
        {...(active === 'trash' ? { 'aria-current': 'page' as const } : {})}
      >
        <IconTrash />
        <span className="nav__label">回收站</span>
        {trashCount !== undefined && trashCount > 0 ? (
          <span className="nav__n">{trashCount}</span>
        ) : null}
      </Link>
    </nav>
  );
}
