# syntax=docker/dockerfile:1

# ============================================================================
# Klipp 生产镜像
# ----------------------------------------------------------------------------
# 三阶段构建，目的是让最终镜像里只有运行所需的东西：
#
#   deps    装依赖（含 devDependencies，构建期需要 typescript / tailwind 等）
#   builder 跑 next build，产出 standalone 包
#   runner  只拷 standalone + static + 迁移与种子脚本
#
# next.config.js 里已配 output: 'standalone'，Next 会把用到的 node_modules
# 文件一起打进 .next/standalone，所以运行阶段不需要再 npm install。
#
# 为什么运行阶段还要装 tsx 与部分依赖：
#   容器首次启动要跑数据库迁移与种子（scripts/*.ts 是 TypeScript），
#   standalone 包只含 Next 应用自身的依赖，不含这些脚本要用的东西。
#   所以运行阶段单独装一份精简依赖，见下方注释。
# ============================================================================

# ---- 1. 依赖层 -------------------------------------------------------------
FROM node:20-alpine AS deps
WORKDIR /app

# 只拷 lock 文件，让依赖层能被 Docker 缓存复用
# —— 改业务代码时不必重新装依赖
COPY package.json package-lock.json ./
RUN npm ci

# ---- 2. 构建层 -------------------------------------------------------------
FROM node:20-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# 构建期不连数据库：页面都是 force-dynamic，next build 不会去查库。
# 但 drizzle 的 schema 导入链会读 DATABASE_URL，给个占位值避免报错。
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
ENV NEXT_TELEMETRY_DISABLED=1

RUN npm run build

# ---- 3. 运行层 -------------------------------------------------------------
FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# 迁移与种子脚本要用的运行时依赖。
#
# ★ 用 npm ci 从 lock 文件装，不手写版本号 ★
# 最初我手写了 drizzle-orm@0.38.4 / jsdom@24，而项目实际是 0.36.4 / 25 ——
# 版本对不上会在容器里出现本地复现不了的行为差异。
#
# ★ 不能加 --omit=dev ★
# tsx 在 devDependencies 里，而迁移与种子脚本是 TypeScript，必须靠它跑。
# 加了 --omit=dev 会让容器启动时报 "tsx: not found"。
#
# 代价是镜像里带了一些运行期用不到的包，换来「本地能跑容器里也能跑」。
# 这是作品集项目，可靠性比镜像体积重要。
# ---- 先拷 standalone 产物 --------------------------------------------------
# ★ 顺序很重要：standalone 必须在 npm ci 之前拷 ★
# standalone 包自带一份精简 node_modules（只含 Next 应用运行时用到的模块）。
# 如果先 npm ci 再拷 standalone，这个精简版会把完整的 node_modules 覆盖掉，
# 容器启动时迁移脚本就会报 Cannot find module 'dotenv/config' —— 实测踩过。
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

# ---- 再补齐迁移与种子脚本需要的依赖 ----------------------------------------
#
# ★ 用 npm ci 从 lock 文件装，不手写版本号 ★
# 最初我手写了 drizzle-orm@0.38.4 / jsdom@24，而项目实际是 0.36.4 / 25 ——
# 版本对不上会在容器里出现本地复现不了的行为差异。
#
# ★ 不能加 --omit=dev ★
# tsx 在 devDependencies 里，而迁移与种子脚本是 TypeScript，必须靠它跑。
# 加了 --omit=dev 会让容器启动时去 npx 下载 tsx，既慢又可能失败。
#
# npm ci 会与 standalone 的精简 node_modules 合并（同名包被完整版覆盖，
# 版本一致所以安全），最终两者都能正常工作。
# ★ 必须显式 --include=dev ★
# 上面设了 NODE_ENV=production，npm ci 在这个环境下会自动省略 devDependencies，
# 而 tsx 恰好在 devDependencies 里 —— 结果只装了 91 个包，
# 容器启动时报 "./node_modules/.bin/tsx: not found" 并陷入崩溃重启循环。实测踩过。
#
# NODE_ENV=production 本身要保留（Next 运行时依赖它），所以在这里显式覆盖。
COPY package.json package-lock.json ./
RUN npm ci --include=dev && npm cache clean --force

# 迁移与种子：容器启动时执行，让面试官打开就有真实数据
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/src ./src
COPY --from=builder /app/drizzle.config.ts ./
COPY --from=builder /app/tsconfig.json ./

COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

# 以非 root 用户运行。node 镜像自带 node 用户，不必新建。
RUN chown -R node:node /app
USER node

EXPOSE 3000

# 健康检查用 Node 自身发请求，不额外装 curl
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
