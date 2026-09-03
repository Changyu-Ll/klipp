import { NextResponse, type NextRequest } from 'next/server';

/**
 * 访问控制中间件
 * ---------------------------------------------------------------------------
 * §7.3 要求「用一个环境变量存访问密码做简单保护」，§8.3 又要求 README 写
 * 「在线试用」。两条同时满足的做法是：ACCESS_PASSWORD 留空即不启用。
 *
 *   线上 Demo   留空 → 全站可访问，招聘方点开就能用，写操作由限流兜住成本
 *   私有化部署  填值 → 全站需要密码
 *
 * 刻意不做的事：不做注册登录体系（§7.3 明确简化为单用户），
 * 不用 JWT（单密码场景下引入签名库是过度设计），
 * 不在中间件里查数据库（middleware 跑在 Edge 运行时，连不了 postgres）。
 */

const COOKIE_NAME = 'klipp_access';

/** 中间件跑在 Edge 运行时，没有 node:crypto，用 Web Crypto。 */
async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function middleware(request: NextRequest) {
  const password = (process.env.ACCESS_PASSWORD ?? '').trim();

  // 未设置密码 = 不启用保护。这是线上 Demo 的默认状态。
  if (password === '') {
    return NextResponse.next();
  }

  const expected = await sha256Hex(`klipp-access:${password}`);
  const provided = request.cookies.get(COOKIE_NAME)?.value;

  if (provided === expected) {
    return NextResponse.next();
  }

  // 登录页与提交密码的端点必须放行，否则会无限重定向
  const { pathname } = request.nextUrl;
  if (pathname === '/unlock' || pathname === '/api/unlock') {
    return NextResponse.next();
  }

  // API 请求返回 401 而非重定向 —— 让前端能区分「没登录」和「页面不存在」
  if (pathname.startsWith('/api/')) {
    return NextResponse.json(
      { ok: false, code: 'LOCKED', message: '本实例启用了访问密码保护' },
      { status: 401 },
    );
  }

  const url = request.nextUrl.clone();
  url.pathname = '/unlock';
  url.search = `?next=${encodeURIComponent(pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    /**
     * 排除静态资源与图标 —— 它们不含用户数据，拦下来只会拖慢首屏。
     * 注意 _next/static 与 _next/image 都要排除，字体也在 _next 下。
     */
    '/((?!_next/static|_next/image|favicon.ico|fonts/).*)',
  ],
};
