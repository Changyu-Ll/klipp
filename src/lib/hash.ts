/**
 * 哈希工具（服务端专用）
 * ---------------------------------------------------------------------------
 * 单独成文件的原因：它依赖 node:crypto，而 url.ts 里的 normalizeUrl 是同构的
 * （客户端也要用它做即时反馈）。放在一起会把 node:crypto 拖进浏览器 bundle，
 * webpack 直接构建失败。
 *
 * 边界因此很清晰：
 *   url.ts   零依赖，同构，只做形态规范化
 *   hash.ts  依赖 node:crypto，仅服务端，负责持久化用的摘要
 */

import { createHash } from 'node:crypto';

export function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** URL 的 sha256，用于唯一索引（URL 可能超出 B-tree 索引长度上限） */
export function urlHash(url: string): string {
  return sha256(url);
}
