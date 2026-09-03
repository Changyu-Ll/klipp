/** @type {import('next').NextConfig} */
const nextConfig = {
  // Docker runner 阶段只复制 .next/standalone 的前提；Vercel 也兼容此设置。
  output: 'standalone',

  // jsdom / @mozilla/readability 只在服务端运行，不要打进客户端 bundle。
  serverExternalPackages: ['jsdom', '@mozilla/readability'],

  eslint: {
    ignoreDuringBuilds: false,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
};

module.exports = nextConfig;
