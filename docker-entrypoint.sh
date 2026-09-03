#!/bin/sh
set -e

# ============================================================================
# 容器启动流程
# ----------------------------------------------------------------------------
#   1. 等数据库就绪（compose 的 depends_on 只保证容器启动，不保证 postgres 可连）
#   2. 跑迁移（幂等，drizzle 记录已执行的迁移）
#   3. 首次启动才播种（★ 关键：重启不能清空数据 ★）
#   4. 起 Next 服务
#
# 为什么种子要判断「首次」：
#   scripts/seed.ts 开头是 truncate ... cascade —— 它设计成可重复执行，
#   代价是会清空现有数据。面试官正在浏览时容器重启（或 docker compose
#   restart）会把他刚才裁定的冲突、编辑的知识块全部抹掉。
#   所以只在数据库为空时播种。
#
# 探测数据库为什么用 TCP 而不是 postgres 驱动：
#   这个容器里 node_modules 有两份（standalone 打包的一份 + npm ci 的一份），
#   模块解析路径依赖工作目录，用驱动去连容易踩到解析不到的坑。
#   TCP 探测只用 Node 内置模块，没有这个风险。
#   真正的连接能力由紧随其后的迁移脚本验证 —— 它连不上就会明确报错。
# ============================================================================

DB_HOST="${DB_HOST:-db}"
DB_PORT="${DB_PORT:-5432}"

echo "→ 等待数据库 ${DB_HOST}:${DB_PORT} …"
i=0
until node -e "
const net = require('net');
const s = net.connect(${DB_PORT}, '${DB_HOST}');
s.setTimeout(3000);
s.on('connect', () => { s.end(); process.exit(0); });
s.on('error', () => process.exit(1));
s.on('timeout', () => { s.destroy(); process.exit(1); });
" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 40 ]; then
    echo "✗ 数据库 40 次重试（约 80 秒）后仍不可连，退出"
    exit 1
  fi
  sleep 2
done
echo "  端口已开放"

echo "→ 执行数据库迁移…"
./node_modules/.bin/tsx scripts/migrate.ts

# 判断是否已播种。用 users 表：种子第一步就建 owner 用户。
#
# 直接用 postgres 驱动查，不走应用代码（src/db）：
# 那条路径要经过 @/ 路径别名与 env 校验，容器里多一层不必要的失败可能。
# 这里只需要一个 count，用最短的路径拿到。
#
# 查询失败（表不存在、连接异常等）一律当作「需要播种」，让流程继续走下去 ——
# 真正的问题会在紧随其后的种子脚本里明确报出来。
echo "→ 检查是否已有数据…"
HAS_DATA=$(node -e "
const postgres = require('postgres');
const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
sql\`select count(*)::int as n from users\`
  .then((r) => { console.log(r[0].n > 0 ? 'yes' : 'no'); return sql.end(); })
  .catch(() => { console.log('no'); })
  .finally(() => process.exit(0));
" 2>/dev/null || echo "no")

if [ "$HAS_DATA" = "yes" ]; then
  echo "  已有数据，跳过播种（保留用户的操作痕迹）"
else
  echo "→ 首次启动，写入种子数据（会真实抓取 7 篇文章正文，约需 30 秒）…"
  # 抓取失败不能让容器起不来 —— 种子对失败有如实降级（标为解析失败态），
  # 而「失败如实呈现」本身就是产品要展示的能力之一。
  ./node_modules/.bin/tsx scripts/seed.ts || echo "  ⚠ 播种部分失败（可能网络受限），应用仍会启动"
fi

echo "→ 启动 Klipp，监听 ${PORT:-3000}"
exec node server.js
