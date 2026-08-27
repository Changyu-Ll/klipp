const { chromium } = require('playwright');

/* Klipp SPA 全链路交互验证
   每条断言都必须来自真实 DOM 状态，不接受「代码看起来对」。 */

const APP = 'file:///Users/sorennali/klipp/outputs/klipp-app.html';
const fails = [];
const log = [];

function check(name, ok, detail) {
  log.push(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
  if (!ok) fails.push(name + (detail ? ': ' + detail : ''));
}

(async () => {
  const b = await chromium.launch({
    channel: 'chrome',
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  const c = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e).split('\n')[0]));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  await p.goto(APP, { waitUntil: 'load' });
  await p.waitForTimeout(500);

  /* ---- 1. 初始状态 ---- */
  const init = await p.evaluate(() => ({
    cards: document.querySelectorAll('.cards .card').length,
    empty: !!document.querySelector('.empty'),
    kbs: document.querySelectorAll('.kb').length,
    unread: [...document.querySelectorAll('.badge-unread')].length,
    token: getComputedStyle(document.documentElement).getPropertyValue('--color-bg-canvas').trim(),
    seeds: document.querySelectorAll('[data-seed]').length,
  }));
  check('设计令牌加载', !!init.token, init.token);
  check('初始为空状态', init.empty && init.cards === 0);
  check('4 个知识库', init.kbs === 4, String(init.kbs));
  check('示例链接可点', init.seeds >= 5, String(init.seeds) + ' 个');

  /* ---- 2. 粘预置链接 → 五阶段处理 → ADD 入库 ---- */
  await p.fill('#urlInput', 'https://arxiv.org/abs/2309.06180');
  await p.press('#urlInput', 'Enter');
  await p.waitForTimeout(200);

  const t0 = await p.evaluate(() => {
    const c = document.querySelector('.cards .card');
    return { cls: c ? c.className : '', stage: c ? (c.querySelector('.chip')||{}).textContent : '', cards: document.querySelectorAll('.cards .card').length };
  });
  check('提交后立即出现处理中卡片', t0.cards === 1 && /card--parsing/.test(t0.cls), t0.cls);

  // 记录入库前计数
  const before = await p.evaluate(() => Number(document.querySelector('[data-counter="kb-infra"]').textContent));

  // 等流水线跑完（0.9+0.7+1.1 ≈ 2.7s）
  await p.waitForTimeout(3600);
  const t1 = await p.evaluate(() => {
    const c = document.querySelector('.cards .card');
    return {
      cls: c ? c.className : '',
      chips: [...c.querySelectorAll('.card__impact .chip')].map(x => x.textContent.trim()),
      title: (c.querySelector('.card__title')||{}).textContent || '',
      summary: (c.querySelector('.card__summary')||{}).textContent || '',
      counter: Number(document.querySelector('[data-counter="kb-infra"]').textContent),
      feed: document.querySelectorAll('.chg').length,
      demoFlag: !!c.querySelector('.demoflag'),
      kbVersion: (document.querySelector('[data-kbrow="kb-infra"] .e-meta')||{}).textContent || '',
    };
  });
  check('卡片跑到完成态', /card--done/.test(t1.cls), t1.cls);
  check('真实标题（非降级）', /PagedAttention/.test(t1.title), t1.title.slice(0, 40));
  check('预置链接不标演示数据', !t1.demoFlag);
  check('产生 ADD chip', t1.chips.some(x => /ADD/.test(x)), t1.chips.join(','));
  check('知识库计数器 +1', t1.counter === before + 1, `${before} → ${t1.counter}`);
  check('变更流出现条目', t1.feed >= 1, String(t1.feed) + ' 条');
  check('知识库版本递增', /v7/.test(t1.kbVersion), t1.kbVersion);

  /* ---- 3. 变更流折叠状态 ---- */
  const feedState = await p.evaluate(() => ({
    total: document.querySelectorAll('.chg').length,
    open: document.querySelectorAll('.chg.is-open').length,
  }));
  check('ADD 默认折叠', feedState.open === 0, `${feedState.open}/${feedState.total} 展开`);

  await p.click('.chg .chg__row');
  await p.waitForTimeout(200);
  const afterToggle = await p.evaluate(() => document.querySelectorAll('.chg.is-open').length);
  check('变更流可展开', afterToggle === 1, String(afterToggle));

  /* ---- 4. 任意链接降级 ---- */
  await p.fill('#urlInput', 'https://example.com/blog/some-llm-serving-note');
  await p.press('#urlInput', 'Enter');
  await p.waitForTimeout(3600);
  const deg = await p.evaluate(() => {
    const c = document.querySelector('.cards .card');
    return { demoFlag: !!c.querySelector('.demoflag'), title: (c.querySelector('.card__title')||{}).textContent||'',
             cls: c.className, chips: [...c.querySelectorAll('.card__impact .chip')].map(x=>x.textContent.trim()) };
  });
  check('任意链接标「演示数据」', deg.demoFlag, deg.title.slice(0, 40));
  check('降级链接也能完成入库', /card--done/.test(deg.cls) && deg.chips.length > 0, deg.chips.join(','));

  /* ---- 5. 非法链接被拦 ---- */
  await p.fill('#urlInput', 'http://127.0.0.1:8080/admin');
  await p.press('#urlInput', 'Enter');
  await p.waitForTimeout(300);
  const blocked = await p.evaluate(() => {
    const e = document.getElementById('inputErr');
    return { shown: e && !e.hidden, msg: e ? e.textContent : '', cards: document.querySelectorAll('.cards .card').length };
  });
  check('内网地址被拦截', blocked.shown && /内网|安全/.test(blocked.msg), blocked.msg);

  /* ---- 6. 低置信度 → 待分类确认 ---- */
  await p.fill('#urlInput', 'https://www.nowcoder.com/discuss/early-batch-2027');
  await p.press('#urlInput', 'Enter');
  await p.waitForTimeout(3600);
  const unc = await p.evaluate(() => {
    const c = [...document.querySelectorAll('.cards .card')].find(x => /card--unclassified/.test(x.className));
    return { found: !!c, hasConfirm: c ? !!c.querySelector('[data-confirm]') : false,
             conf: c ? (c.querySelector('.conf__pct')||{}).textContent : '' };
  });
  check('低置信度进入待确认', unc.found && unc.hasConfirm, '置信度 ' + unc.conf);

  await p.click('[data-confirm]');
  await p.waitForTimeout(400);
  const confirmScreen = await p.evaluate(() => ({
    opts: document.querySelectorAll('[data-pick]').length,
    hasWhy: [...document.querySelectorAll('.opt__why')].every(e => e.textContent.trim().length > 15),
    hasHint: !!document.querySelector('.hint__t'),
  }));
  check('确认屏有多个候选类别', confirmScreen.opts >= 3, String(confirmScreen.opts));
  check('候选都带具体理由', confirmScreen.hasWhy);
  check('提示标签会重新生成', confirmScreen.hasHint);

  const kbCareerBefore = await p.evaluate(() => {
    // 回到工作台读计数
    return null;
  });
  await p.click('[data-pick]');
  await p.waitForTimeout(1000);
  const afterConfirm = await p.evaluate(() => {
    const c = [...document.querySelectorAll('.cards .card')].find(x => /nowcoder/.test(x.textContent));
    return { cls: c ? c.className : '', chips: c ? [...c.querySelectorAll('.card__impact .chip')].map(x=>x.textContent.trim()) : [],
             overlay: !!document.querySelector('.overlay') };
  });
  check('确认后卡片完成入库', /card--done/.test(afterConfirm.cls) && afterConfirm.chips.length > 0, afterConfirm.chips.join(','));
  check('确认后回到工作台', !afterConfirm.overlay);

  /* ---- 7. 解析失败路径 ---- */
  await p.fill('#urlInput', 'https://research.example-sec.com/report/2026h1');
  await p.press('#urlInput', 'Enter');
  await p.waitForTimeout(2000);
  const failCard = await p.evaluate(() => {
    const c = [...document.querySelectorAll('.cards .card')].find(x => /card--failed/.test(x.className));
    return { found: !!c, hasKept: c ? !!c.querySelector('.kv__mark--ok') : false, hasBtn: c ? !!c.querySelector('[data-fail]') : false };
  });
  check('登录墙进入失败态', failCard.found, '');
  check('失败卡片仍显示已保留字段', failCard.hasKept);

  await p.click('[data-fail]');
  await p.waitForTimeout(400);
  const failScreen = await p.evaluate(() => ({
    fields: document.querySelectorAll('.fields .frow').length,
    steps: document.querySelectorAll('.steps .step').length,
    retry: document.querySelectorAll('[data-retry]').length,
    manual: !!document.querySelector('#manualText'),
  }));
  check('失败屏字段对照', failScreen.fields >= 8, String(failScreen.fields) + ' 行');
  check('五步骤独立状态', failScreen.steps === 5, String(failScreen.steps));
  check('失败步骤可重试', failScreen.retry >= 1, String(failScreen.retry));
  check('有手工粘贴正文入口', failScreen.manual);

  // 手工正文兜底
  await p.click('#fillDemo');
  await p.waitForTimeout(200);
  await p.click('[data-manual]');
  await p.waitForTimeout(2000);
  const afterManual = await p.evaluate(() => {
    const c = [...document.querySelectorAll('.cards .card')].find(x => /example-sec/.test(x.textContent));
    return { cls: c ? c.className : '', chips: c ? [...c.querySelectorAll('.card__impact .chip')].map(x=>x.textContent.trim()) : [] };
  });
  check('手工正文可救回失败卡片', /card--done/.test(afterManual.cls) && afterManual.chips.length > 0, afterManual.chips.join(','));

  /* ---- 8. CONFLICT 触发与三出口裁定 ---- */
  await p.fill('#urlInput', 'https://platform.openai.com/docs/guides/prompt-caching');
  await p.press('#urlInput', 'Enter');
  await p.waitForTimeout(3600);
  const conf = await p.evaluate(() => {
    const c = [...document.querySelectorAll('.cards .card')].find(x => /platform\.openai/.test(x.textContent));
    return {
      chips: c ? [...c.querySelectorAll('.card__impact .chip')].map(x=>x.textContent.trim()) : [],
      feedOpen: document.querySelectorAll('.chg.is-open').length,
      conflictFeed: [...document.querySelectorAll('.chg')].some(f => /CONFLICT/.test(f.textContent)),
      unread: [...document.querySelectorAll('.badge-unread')].length,
    };
  });
  check('产生 CONFLICT chip', conf.chips.some(x=>/CONFLICT/.test(x)), conf.chips.join(','));
  check('CONFLICT 默认展开', conf.feedOpen >= 1, String(conf.feedOpen));
  check('挂未读角标', conf.unread >= 1, String(conf.unread));

  // 记录裁定前状态
  const beforeResolve = await p.evaluate(() => ({
    count: Number(document.querySelector('[data-counter="kb-product"]').textContent),
    unread: [...document.querySelectorAll('.badge-unread')].length,
  }));

  await p.click('.chg [data-go="conflict"]');
  await p.waitForTimeout(400);
  const conflictScreen = await p.evaluate(() => {
    const ex = [...document.querySelectorAll('.exit')];
    const rects = ex.map(e => { const r = e.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); });
    return {
      exits: ex.length, rects,
      equalWidth: new Set(ex.map(e => Math.round(e.getBoundingClientRect().width))).size === 1,
      hasCoexist: ex.some(e => /两者并存/.test(e.textContent)),
      quotes: document.querySelectorAll('.qquote').length,
      sidesEqual: (() => {
        const s = [...document.querySelectorAll('.duel > section')];
        return s.length === 2 && Math.abs(s[0].getBoundingClientRect().width - s[1].getBoundingClientRect().width) < 2;
      })(),
      hasWhy: !!document.querySelector('.why__t'),
      hasDefer: !!document.querySelector('.defer'),
    };
  });
  check('三个裁定出口', conflictScreen.exits === 3, String(conflictScreen.exits));
  check('三出口等宽（视觉等权）', conflictScreen.equalWidth, conflictScreen.rects.join(' '));
  check('含「两者并存」第三出口', conflictScreen.hasCoexist);
  check('双向并列等宽', conflictScreen.sidesEqual);
  check('两侧都有原文引文', conflictScreen.quotes === 2, String(conflictScreen.quotes));
  check('有「为什么是真冲突」说明', conflictScreen.hasWhy);
  check('有暂不决定出口', conflictScreen.hasDefer);

  // 选「两者并存」
  await p.evaluate(() => {
    const e = [...document.querySelectorAll('.exit')].find(x => /两者并存/.test(x.textContent));
    e.click();
  });
  await p.waitForTimeout(500);
  const afterResolve = await p.evaluate(() => ({
    resolved: !!document.querySelector('.resolved'),
    text: (document.querySelector('.resolved')||{}).textContent || '',
  }));
  check('裁定后显示结果', afterResolve.resolved, afterResolve.text.slice(0, 60).replace(/\s+/g,' '));

  await p.click('.otop [data-go="workbench"]');
  await p.waitForTimeout(400);
  const wbAfter = await p.evaluate(() => ({
    count: Number(document.querySelector('[data-counter="kb-product"]').textContent),
    unread: [...document.querySelectorAll('.badge-unread')].length,
  }));
  check('裁定真的新增知识条目', wbAfter.count > beforeResolve.count, `${beforeResolve.count} → ${wbAfter.count}`);
  check('裁定后未读角标减少', wbAfter.unread < beforeResolve.unread, `${beforeResolve.unread} → ${wbAfter.unread}`);

  /* ---- 9. 知识库全页含裁定产物 ---- */
  await p.click('[data-kbrow="kb-product"]');
  await p.waitForTimeout(400);
  const kbPage = await p.evaluate(() => ({
    h2: [...document.querySelectorAll('.e-h2')].map(e=>e.textContent.trim()),
    cites: document.querySelectorAll('.cite').length,
    hasCoexistBlock: /适用条件分野/.test(document.body.textContent),
    disputeResolved: /已裁定/.test((document.querySelector('.dispute')||{}).textContent || ''),
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  check('六段结构完整', kbPage.h2.length >= 5, kbPage.h2.join('/'));
  check('知识块挂来源角标', kbPage.cites >= 3, String(kbPage.cites));
  check('裁定产物写入知识库', kbPage.hasCoexistBlock);
  check('分歧区标为已裁定', kbPage.disputeResolved);
  check('知识库页无横向溢出', kbPage.overflowX <= 2, String(kbPage.overflowX));

  /* ---- 10. 版本历史 ---- */
  await p.click('.otop [data-go="versions"]');
  await p.waitForTimeout(400);
  const vPage = await p.evaluate(() => ({
    versions: document.querySelectorAll('.ver').length,
    hasRestore: document.querySelectorAll('[data-restore]').length,
    diffBlocks: document.querySelectorAll('.diff__body .kblock').length,
    resolutionInHistory: /裁定分歧/.test(document.body.textContent),
  }));
  check('版本时间轴有多版', vPage.versions >= 5, String(vPage.versions));
  check('裁定记入版本历史', vPage.resolutionInHistory);
  check('diff 显示变更块', vPage.diffBlocks >= 1, String(vPage.diffBlocks));

  const vBefore = vPage.versions;
  await p.click('.restore [data-restore]');
  await p.waitForTimeout(400);
  const vAfter = await p.evaluate(() => document.querySelectorAll('.ver').length);
  check('恢复版本产生新记录', vAfter === vBefore + 1, `${vBefore} → ${vAfter}`);

  /* ---- 11. 卡片详情 ---- */
  await p.evaluate(() => window.klippStore.go('workbench'));
  await p.waitForTimeout(300);
  await p.evaluate(() => {
    const c = [...document.querySelectorAll('.cards .card')].find(x => /card--done/.test(x.className) && /PagedAttention/.test(x.textContent));
    if (c) c.click();
  });
  await p.waitForTimeout(400);
  const detail = await p.evaluate(() => ({
    drawer: !!document.querySelector('.drawer'),
    points: document.querySelectorAll('.pt').length,
    paraCites: document.querySelectorAll('.cite--para').length,
    contrib: document.querySelectorAll('.contrib__item').length,
    tagOrigin: document.querySelectorAll('.tag__origin').length,
  }));
  check('详情抽屉打开', detail.drawer);
  check('干货要点逐条列出', detail.points >= 2, String(detail.points));
  check('要点挂原文依据角标', detail.paraCites >= 2, String(detail.paraCites));
  check('展示对知识库的贡献', detail.contrib >= 1, String(detail.contrib));
  check('标签标注 AI 来源', detail.tagOrigin >= 1, String(detail.tagOrigin));

  /* ---- 12. 全局检查 ---- */
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  const global = await p.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    atomicColors: /--c-(warm|green|amber|red)-\d/.test(document.querySelector('style').textContent),
    cards: document.querySelectorAll('.cards .card').length,
  }));
  check('工作台无横向溢出', global.overflowX <= 2, String(global.overflowX));
  check('SPA 样式无原子色阶', !global.atomicColors);
  check('累计卡片数正确', global.cards >= 5, String(global.cards) + ' 张');
  check('零 JS 错误', errs.length === 0, errs.slice(0, 3).join(' | '));

  /* ---- 13. 1280px ---- */
  await c.close();
  const c2 = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const p2 = await c2.newPage();
  const errs2 = [];
  p2.on('pageerror', e => errs2.push(String(e).split('\n')[0]));
  await p2.goto(APP, { waitUntil: 'load' });
  await p2.waitForTimeout(400);
  await p2.evaluate(() => window.klippStore.go('conflict', 'dispute-rag'));
  await p2.waitForTimeout(400);
  const narrow = await p2.evaluate(() => ({
    ov: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    exits: document.querySelectorAll('.exit').length,
  }));
  check('1280px 裁定屏无溢出', narrow.ov <= 2, String(narrow.ov));
  check('1280px 零 JS 错误', errs2.length === 0, errs2.slice(0,2).join('|'));
  await p2.screenshot({ path: '/tmp/klipp-shot/app-1280-conflict.png' });
  await c2.close();
  await b.close();

  console.log(log.join('\n'));
  console.log('\n===== 结论 =====');
  if (fails.length) { console.log(`失败 ${fails.length} 项：`); fails.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
  console.log(`全部 ${log.length} 项通过`);
})();
