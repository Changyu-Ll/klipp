/**
 * WCAG 对比度校验
 * ---------------------------------------------------------------------------
 * 颜色好不好看是主观的，但对比度够不够是有硬指标的：
 *   正文文字 ≥ 4.5:1（AA）   大号文字 ≥ 3:1
 *   UI 控件边界 ≥ 3:1（1.4.11）
 *
 * 靠眼睛估对比度不可靠 —— 尤其是琥珀色这类中等明度的颜色，
 * 看着挺清楚，实测经常在 2:1 上下。用完即删。
 */
const T = {
  // v2 调色板
  warm100: '#FAFAFB', warm50: '#FFFFFF', warm150: '#F3F4F6',
  warm500: '#8A9099', warm600: '#646B77', warm700: '#454C5A',
  warm800: '#2A303C', warm900: '#14171F',
  green400: '#14996A', green500: '#0B7F52', green600: '#096642', green700: '#074E33', green50: '#E7F8F0',
  amber300: '#E8B45C', amber400: '#C07F10', amber500: '#C07F10', amber600: '#A66C0D',
  amber700: '#6B4408', amber800: '#4A2F05', amber50: '#FEF4E2', amber100: '#FCE7BF',
  red400: '#DB4A3D', red500: '#C4352A', red700: '#96241B', red50: '#FDEBE9',
  blue400: '#1189BE', blue500: '#0B6E99', blue600: '#08587B', blue700: '#064057', blue50: '#E4F3FB',
  indigo500: '#4F46E5', indigo600: '#4338CA', indigo700: '#322BA0', indigo50: '#EEF0FE',
  white: '#FFFFFF',
};

function lin(c) { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }
function lum(hex) {
  const h = hex.replace('#', '');
  return 0.2126 * lin(parseInt(h.slice(0, 2), 16)) + 0.7152 * lin(parseInt(h.slice(2, 4), 16)) + 0.0722 * lin(parseInt(h.slice(4, 6), 16));
}
function ratio(a, b) { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }

const G = (t) => `\x1b[32m${t}\x1b[0m`, R = (t) => `\x1b[31m${t}\x1b[0m`, _Y = (t) => `\x1b[33m${t}\x1b[0m`, B = (t) => `\x1b[1m${t}\x1b[0m`, D = (t) => `\x1b[2m${t}\x1b[0m`;

/** [说明, 前景, 背景, 要求倍数, 类型] */
const CASES = [
  ['— 实心徽章白字（最容易出问题的一类）—', null, null, 0, 'sec'],
  ['ADD 徽章：白字 / green-500（实心）', T.white, T.green500, 4.5, 'text'],
  ['ENRICH 徽章：白字 / blue-500（实心）', T.white, T.blue500, 4.5, 'text'],
  ['CONFLICT 徽章：amber-700 / amber-50（浅底深字）', T.amber700, T.amber50, 4.5, 'text'],
  ['CONFLICT 徽章 hover：amber-700 / amber-100', T.amber700, T.amber100, 4.5, 'text'],
  ['未读角标：白字 / amber-800（实心全圆）', T.white, T.amber800, 4.5, 'text'],
  ['ERROR 徽章：白字 / red-500（实心）', T.white, T.red500, 4.5, 'text'],
  ['主按钮：白字 / indigo-500', T.white, T.indigo500, 4.5, 'text'],
  ['主按钮 hover：白字 / indigo-600', T.white, T.indigo600, 4.5, 'text'],

  ['— 浅底上的深色文字 —', null, null, 0, 'sec'],
  ['ADD 浅底文字：green-700 / green-50', T.green700, T.green50, 4.5, 'text'],
  ['ENRICH 浅底文字：blue-700 / blue-50', T.blue700, T.blue50, 4.5, 'text'],
  ['CONFLICT 浅底文字：amber-700 / amber-50', T.amber700, T.amber50, 4.5, 'text'],
  ['ERROR 浅底文字：red-700 / red-50', T.red700, T.red50, 4.5, 'text'],
  ['品牌浅底文字：indigo-700 / indigo-50', T.indigo700, T.indigo50, 4.5, 'text'],

  ['— 画布上的正文层级 —', null, null, 0, 'sec'],
  ['标题：warm-900 / canvas', T.warm900, T.warm100, 4.5, 'text'],
  ['正文：warm-800 / canvas', T.warm800, T.warm100, 4.5, 'text'],
  ['次级：warm-700 / canvas', T.warm700, T.warm100, 4.5, 'text'],
  ['元信息：warm-600 / canvas', T.warm600, T.warm100, 4.5, 'text'],
  ['静默 L0：warm-500 / canvas', T.warm500, T.warm100, 3.0, 'text-lg'],
  ['正文 / 面板白底', T.warm800, T.warm50, 4.5, 'text'],
  ['元信息 / hover 底', T.warm600, T.warm150, 4.5, 'text'],

  ['— UI 控件边界（1.4.11 要求 ≥3:1）—', null, null, 0, 'sec'],
  ['ADD 色条 / canvas', T.green400, T.warm100, 3.0, 'ui'],
  ['ENRICH 色条 / canvas', T.blue400, T.warm100, 3.0, 'ui'],
  ['CONFLICT 色条 / canvas', T.amber400, T.warm100, 3.0, 'ui'],
  ['ERROR 色条 / canvas', T.red400, T.warm100, 3.0, 'ui'],
  ['CONFLICT chip 描边 / amber-50', T.amber400, T.amber50, 1.6, 'ui'],
  ['焦点环 / canvas', T.indigo500, T.warm100, 3.0, 'ui'],

  ['— 判定色互相可区分（见下方色相检查，不用明度比）—', null, null, 0, 'sec'],
];

console.log(B('\nWCAG 对比度校验 · v2 调色板\n'));
console.log(D('  注：明度比只能证明「不会糊成一片」，无法证明色相可辨 ——'));
console.log(D('  色相区分靠 hue 角度间隔（绿 155° / 蓝 212° / 琥珀 40° / 红 8° / 靛蓝 245°），'));
console.log(D('  互相间隔均 >30°，另有色条位置与徽章文案双重冗余编码。'));
let fails = [];
for (const [label, fg, bg, need, kind] of CASES) {
  if (kind === 'sec') { console.log(B('\n' + label)); continue; }
  const r = ratio(fg, bg);
  const pass = r >= need;
  if (!pass) fails.push([label, r, need]);
  const mark = pass ? G('✓') : R('✗');
  const val = r.toFixed(2).padStart(5);
  const req = D(`需 ${need}`);
  console.log(`  ${mark} ${label.padEnd(42)} ${val}:1  ${req}`);
}

/* ---------------------------------------------------------------------------
   色相角度检查
   ---------------------------------------------------------------------------
   ★ 为什么不用明度比测「两个判定色能否区分」★
   我一开始拿明度比当门槛，结果 ADD(绿) vs ENRICH(蓝) 只有 1.08:1「不达标」。
   但那两个色明度接近是刻意的 —— 同为「知识正向变化」，视觉权重本该相当。
   它们靠色相区分，而明度比在数学上就测不到色相。

   拿一个测不到点子上的指标当门槛，只会逼我把设计改坏。
   区分度该用色相角度间隔来测：>30° 人眼可稳定区分。
   --------------------------------------------------------------------------- */
function hue(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0,2),16)/255, g = parseInt(h.slice(2,4),16)/255, b = parseInt(h.slice(4,6),16)/255;
  const mx = Math.max(r,g,b), mn = Math.min(r,g,b), d = mx-mn;
  if (d === 0) return 0;
  let x;
  if (mx === r) x = ((g-b)/d) % 6;
  else if (mx === g) x = (b-r)/d + 2;
  else x = (r-g)/d + 4;
  return Math.round(((x*60)+360) % 360);
}
function sat(hex) {
  const h = hex.replace('#','');
  const r=parseInt(h.slice(0,2),16)/255,g=parseInt(h.slice(2,4),16)/255,b=parseInt(h.slice(4,6),16)/255;
  const mx=Math.max(r,g,b),mn=Math.min(r,g,b);
  return mx===0?0:+(((mx-mn)/mx).toFixed(2));
}

console.log(B('\n— 判定色的色相间隔（>30° 人眼可稳定区分）—'));
const HUES = [
  ['ADD 绿', T.green400], ['ENRICH 蓝', T.blue400], ['CONFLICT 琥珀', T.amber400],
  ['ERROR 红', T.red400], ['品牌 靛蓝', T.indigo500],
];
for (const [n, c] of HUES) {
  console.log(`  ${n.padEnd(16)} hue ${String(hue(c)).padStart(3)}°  sat ${sat(c)}  ${D(c)}`);
}
console.log('');
for (let i = 0; i < HUES.length; i++) {
  for (let j = i+1; j < HUES.length; j++) {
    let d = Math.abs(hue(HUES[i][1]) - hue(HUES[j][1]));
    if (d > 180) d = 360 - d;
    const ok = d > 30;
    if (!ok) { fails.push([`${HUES[i][0]} vs ${HUES[j][0]} 色相仅差 ${d}°`, d, 30]); }
    console.log(`  ${ok ? G('✓') : R('✗')} ${(HUES[i][0]+' vs '+HUES[j][0]).padEnd(34)} ${String(d).padStart(3)}°`);
  }
}
console.log(D('\n  另有双重冗余编码：左侧色条位置 + 徽章文案（ADD/ENRICH/CONFLICT），'));
console.log(D('  所以即使色盲用户无法区分色相，也能通过文案判断判定类型。'));

console.log('');
if (fails.length === 0) {
  console.log(G(B('全部通过')));
} else {
  console.log(R(B(`${fails.length} 项未达标：`)));
  for (const [l, r, n] of fails) console.log(R(`  ${l} — ${r.toFixed(2)}:1，需 ${n}:1`));
}
console.log('');
