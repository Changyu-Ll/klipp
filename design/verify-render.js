const { chromium } = require('playwright');

/* Klipp 全屏渲染验证
   重叠检测修正：滚动容器内的元素需先与容器可视区求交，
   否则被 overflow 裁掉的部分会被误判为「遮挡」。 */
const SCREENS = [
  ['index.html', '导航总览'],
  ['klipp-01-workbench.html', 'S1 双栏工作台'],
  ['klipp-02-card-detail.html', 'S2 卡片详情'],
  ['klipp-03-conflict.html', 'S3 冲突裁定'],
  ['klipp-04-low-confidence.html', 'S4 低置信度'],
  ['klipp-05-parse-failure.html', 'S5 解析失败'],
  ['klipp-06-knowledge-base.html', 'S6 知识库全页'],
  ['klipp-07-version-diff.html', 'S7 版本对比'],
];

(async () => {
  const b = await chromium.launch({
    channel: 'chrome',
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  const fails = [];

  for (const [file, name] of SCREENS) {
    for (const w of [1440, 1280]) {
      const c = await b.newContext({ viewport: { width: w, height: 900 } });
      const p = await c.newPage();
      const errs = [];
      p.on('pageerror', e => errs.push(String(e).split('\n')[0]));
      p.on('console', m => { if (m.type() === 'error') errs.push('console:' + m.text()); });
      await p.goto('file:///Users/sorennali/klipp/outputs/' + file);
      await p.waitForTimeout(600);

      const d = await p.evaluate(() => ({
        ovX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        token: getComputedStyle(document.documentElement).getPropertyValue('--color-bg-canvas').trim(),
        deadLinks: [...document.querySelectorAll('a[href$=".html"]')].map(a => a.getAttribute('href')),
      }));

      if (errs.length) fails.push(`${name}@${w}: JS 错误 ${errs.join('|')}`);
      if (d.ovX > 2) fails.push(`${name}@${w}: 横向溢出 ${d.ovX}px`);
      if (!d.token) fails.push(`${name}@${w}: 令牌未加载`);

      if (w === 1440) await p.screenshot({ path: `/tmp/klipp-shot/v-${file.replace('.html', '')}.png` });
      await c.close();
    }
  }

  // S1 专项
  const c = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await c.newPage();
  await p.goto('file:///Users/sorennali/klipp/outputs/klipp-01-workbench.html');
  await p.waitForTimeout(900);
  const s1 = await p.evaluate(() => {
    // 可视区求交后的真实重叠
    const clip = (r, host) => {
      const h = host.getBoundingClientRect();
      return { top: Math.max(r.top, h.top), bottom: Math.min(r.bottom, h.bottom), left: Math.max(r.left, h.left), right: Math.min(r.right, h.right) };
    };
    const note = document.querySelector('.protonote').getBoundingClientRect();
    const hit = [];
    document.querySelectorAll('.card, .kb, .chg, .listbar').forEach(el => {
      const host = el.closest('.klipp-col-utility, .klipp-col-editorial') || document.documentElement;
      const v = clip(el.getBoundingClientRect(), host);
      if (v.bottom <= v.top || v.right <= v.left) return;      // 已被裁掉，不可见
      const ox = Math.min(note.right, v.right) - Math.max(note.left, v.left);
      const oy = Math.min(note.bottom, v.bottom) - Math.max(note.top, v.top);
      if (ox > 2 && oy > 2) hit.push((el.className || '').split(' ')[0]);
    });
    const bar = document.querySelector('.inputbar').getBoundingClientRect();
    const lb = document.querySelector('.listbar').getBoundingClientRect();
    const pe = document.getElementById('l1-path');
    const pb = pe.getBoundingClientRect();
    const bx = s => { const e = document.querySelector(s); const cs = getComputedStyle(e);
      return { fs: parseFloat(cs.fontSize), lh: parseFloat(cs.lineHeight), fam: cs.fontFamily.split(',')[0].replace(/"/g, '') }; };
    return {
      hit, barOverlap: Math.round(bar.bottom - lb.top),
      pageOvY: Math.round(document.documentElement.scrollHeight - window.innerHeight),
      l1len: Math.round(pe.getTotalLength()),
      l1vis: pb.width > 10 && pb.top < window.innerHeight && pb.bottom > 0,
      l1stroke: getComputedStyle(pe).stroke, l1op: getComputedStyle(pe).opacity,
      cards: document.querySelectorAll('.cards .card').length,
      states: ['done','parsing','ai','unclassified','failed'].filter(s => document.querySelector('.card--' + s)).length,
      chgOpen: document.querySelectorAll('.chg.is-open').length,
      unread: document.querySelectorAll('.badge-unread').length,
      cardPad: getComputedStyle(document.querySelector('.card')).paddingTop,
      left: bx('.klipp-col-utility .card__summary'), right: bx('.klipp-col-editorial .e-body'),
    };
  });
  await c.close();
  await b.close();

  if (s1.hit.length) fails.push('S1: 注释条遮挡 ' + s1.hit.join(','));
  if (s1.barOverlap > 0) fails.push('S1: 输入区压住工具条 ' + s1.barOverlap + 'px');
  if (s1.pageOvY > 4) fails.push('S1: 整页纵向溢出 ' + s1.pageOvY + 'px');
  if (s1.l1len < 50 || !s1.l1vis) fails.push('S1: L1 连线异常');
  if (parseFloat(s1.cardPad) < 10) fails.push('S1: 卡片内边距 ' + s1.cardPad);
  if (s1.cards < 8 || s1.states !== 5) fails.push('S1: 卡片/状态覆盖不足');
  if (s1.chgOpen !== 1) fails.push('S1: 变更流展开数 ' + s1.chgOpen);
  const ratio = s1.right.lh / s1.left.lh;
  if (ratio < 1.35) fails.push('S1: 行盒比值 ' + ratio.toFixed(2));

  console.log('===== S1 实测 =====');
  console.log('L1 连线      ' + s1.l1len + 'px  可见=' + s1.l1vis + '  ' + s1.l1stroke + '  opacity ' + s1.l1op);
  console.log('卡片         ' + s1.cards + ' 张 / ' + s1.states + ' 种状态 / 内边距 ' + s1.cardPad);
  console.log('左栏行盒     ' + s1.left.fs + 'px × ' + s1.left.lh + 'px  ' + s1.left.fam);
  console.log('右栏行盒     ' + s1.right.fs + 'px × ' + s1.right.lh + 'px  ' + s1.right.fam);
  console.log('行盒比值     ' + ratio.toFixed(2) + (ratio >= 1.35 ? '  OK' : '  FAIL'));
  console.log('变更流/角标  ' + s1.chgOpen + ' 展开 / ' + s1.unread + ' 角标');
  console.log('遮挡         ' + s1.hit.length + ' 处 / 输入区重叠 ' + s1.barOverlap + 'px / 纵向溢出 ' + s1.pageOvY + 'px');
  console.log('\n===== 8 屏 × 2 视口 =====');
  if (fails.length) { console.log('失败 ' + fails.length + ' 项:'); fails.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
  console.log('全部通过：零 JS 错误、零横向溢出、令牌均加载');
})();
