/**
 * 展示格式化
 * ---------------------------------------------------------------------------
 * spec §6.3 明确指出 demo 里「刚刚」「3 天前」是硬编码的，真实现必须由
 * 真实时间戳计算。本模块就是那个计算。
 *
 * 注意：这里全部是纯函数，且在服务端渲染时执行。
 * 服务端与客户端时区不一致会导致 hydration 不匹配，所以相对时间一律在
 * 服务端算好后作为字符串传下去，客户端不重算。
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 把时间戳格式化为「刚刚 / 12 分钟前 / 2 小时前 / 昨天 / 3 天前 / 2026-05-12」 */
export function relativeTime(date: Date, now: Date = new Date()): string {
  const diff = now.getTime() - date.getTime();

  if (diff < 0) return '刚刚';
  if (diff < MINUTE) return '刚刚';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`;

  // 用「日历天差」而非「小时差 / 24」，否则 23:00 存的东西次日 08:00 会显示「今天」
  const startOfDay = (d: Date): number => {
    const c = new Date(d);
    c.setHours(0, 0, 0, 0);
    return c.getTime();
  };
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / DAY);

  if (dayDiff === 1) return '昨天';
  if (dayDiff < 30) return `${dayDiff} 天前`;

  return formatDate(date);
}

export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${formatDate(date)} ${hh}:${mm}`;
}

/** 置信度转百分比整数字符串。不做四舍五入到 0.5，避免 62% 显示成 62.5%。 */
export function confidencePercent(conf: number): string {
  return `${Math.round(conf * 100)}%`;
}

/** 站点首字母，用于卡片左侧的 favicon 占位方块 */
export function siteInitial(site: string): string {
  const cleaned = site.replace(/^www\./, '');
  return (cleaned[0] ?? '?').toUpperCase();
}
