#!/usr/bin/env node
// 머니핏 카드뉴스 렌더러 — content JSON → 1080x1350 PNG 카드
// 사용: node render.mjs content/<issue>.json   (없으면 content/ 전체 렌더)
import { readFileSync, readdirSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const W = 1080, H = 1350;

// 머니핏 로고 (있으면 인라인 data URI로 임베드 → setContent 렌더에서도 표시됨)
let LOGO_URI = '';
try {
  LOGO_URI = `data:image/png;base64,${readFileSync(new URL('./assets/moneyfit-logo.png', import.meta.url)).toString('base64')}`;
} catch { /* 로고 없으면 ₩ 폴백 */ }

const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// "a|b{c}d" → 줄바꿈(|) + 강조({}) 처리
const rich = (s = '') =>
  esc(s).replace(/\|/g, '<br>').replace(/\{([^}]+)\}/g, '<span class="hl">$1</span>');

const STYLE = `
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px}
body{font-family:'Pretendard','Apple SD Gothic Neo','Malgun Gothic',sans-serif;
     display:flex;flex-direction:column;justify-content:space-between;padding:96px 88px}
.hl{color:#7FB8FF}
/* cover / cta = dark */
body.cover{background:linear-gradient(150deg,#0B1F33 0%,#123A6B 55%,#1A73E8 100%);color:#fff}
body.cta{background:linear-gradient(160deg,#1A73E8 0%,#0B1F33 100%);color:#fff}
.top{display:flex;align-items:center;gap:16px;font-size:30px;font-weight:700;opacity:.9}
.dot{width:18px;height:18px;border-radius:50%;background:#4A9EFF}
.cover h1{font-size:104px;line-height:1.18;font-weight:800;letter-spacing:-2px}
.cover p{margin-top:40px;font-size:42px;line-height:1.5;font-weight:500;opacity:.92}
.bottom{display:flex;justify-content:space-between;align-items:flex-end;font-size:30px;opacity:.85}
.badge{border:2px solid rgba(255,255,255,.5);border-radius:999px;padding:14px 30px;font-weight:700}
/* stat / list = light */
body.stat,body.list{background:#F2F6FC;color:#0B1F33}
.num{font-size:40px;font-weight:800;color:#1A73E8}
h2{font-size:78px;line-height:1.2;font-weight:800;letter-spacing:-1.5px;margin-top:18px}
.box{background:#fff;border-radius:36px;padding:56px;margin-top:56px;box-shadow:0 24px 60px rgba(11,31,51,.10)}
.row{display:flex;justify-content:space-between;align-items:baseline;padding:26px 0;border-bottom:1px solid #E6EDF6;font-size:40px;font-weight:600}
.row:last-child{border-bottom:0}.row .v{font-weight:800}.row .total{color:#DC2626}
.note{margin-top:44px;font-size:38px;line-height:1.55;color:#5B6B7B;font-weight:500}
ul{margin-top:40px;list-style:none}
li{display:flex;gap:24px;align-items:flex-start;font-size:42px;line-height:1.45;font-weight:500;margin-bottom:30px}
/* 항목은 권하는 말일 때도, 조심하라는 말일 때도 있어 ✕·✓ 대신 뜻 없는 점을 쓴다 */
li .pt{flex:none;width:20px;height:20px;border-radius:50%;background:#1A73E8;margin-top:20px}
li .hl{color:#1A73E8;font-weight:800}
.tip{background:#1A73E8;color:#fff;border-radius:36px;padding:48px 52px;font-size:44px;line-height:1.45;font-weight:700;margin-top:8px}
.foot{font-size:28px;color:#9AA8B6;font-weight:600}
.cta body,.logo{display:flex;align-items:center;gap:18px;font-size:38px;font-weight:800}
.logo .mark{width:74px;height:74px;border-radius:18px;background:#fff;color:#1A73E8;font-size:40px;font-weight:900;display:flex;align-items:center;justify-content:center;overflow:hidden}
.logo .mark img{width:100%;height:100%;object-fit:cover}
.cta h1{font-size:96px;line-height:1.18;font-weight:800;letter-spacing:-2px}
.cta .sub{margin-top:36px;font-size:44px;line-height:1.5;font-weight:500;opacity:.92}
.fcard{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.25);border-radius:32px;padding:44px 48px;margin-top:8px;display:flex;flex-direction:column;gap:18px}
.fcard .line{display:flex;align-items:center;gap:20px;font-size:40px;font-weight:600}
.check{color:#5BE7A9;font-weight:900}
.hint{text-align:center;font-size:34px;font-weight:700;opacity:.9;margin-bottom:22px}
.btn{background:#fff;color:#0B1F33;border-radius:999px;padding:34px 28px;text-align:center;font-size:40px;font-weight:800}
.btn .brand{color:#1A73E8}
`;

function body(card, meta) {
  switch (card.type) {
    case 'cover':
      return `<div class="top"><span class="dot"></span> ${esc(meta.label)}</div>
        <div><h1>${rich(card.title)}</h1><p>${rich(card.sub)}</p></div>
        <div class="bottom"><span>${esc(card.footL || '')}</span><span class="badge">${esc(card.badge || '밀어서 보기 →')}</span></div>`;
    case 'stat': {
      const rows = (card.rows || []).map(r =>
        `<div class="row"><span>${esc(r[0])}</span><span class="v ${r[2] === 'total' ? 'total' : ''}">${esc(r[1])}</span></div>`).join('');
      return `<div><div class="num">${esc(card.num)}</div><h2>${rich(card.title)}</h2>
        <div class="box">${rows}</div>${card.note ? `<p class="note">${rich(card.note)}</p>` : ''}</div>
        <div class="foot">${esc(meta.label)} · ${meta.n}/${meta.total}</div>`;
    }
    case 'list': {
      const items = (card.items || []).map(t => `<li><span class="pt"></span><span>${rich(t)}</span></li>`).join('');
      return `<div><div class="num">${esc(card.num)}</div><h2>${rich(card.title)}</h2>
        <ul>${items}</ul>${card.tip ? `<div class="tip">${rich(card.tip)}</div>` : ''}</div>
        <div class="foot">${esc(meta.label)} · ${meta.n}/${meta.total}</div>`;
    }
    case 'cta': {
      const feats = (card.features || []).map(f => `<div class="line"><span class="check">✓</span> ${esc(f)}</div>`).join('');
      const mark = LOGO_URI ? `<span class="mark"><img src="${LOGO_URI}" alt=""></span>` : `<span class="mark">₩</span>`;
      const hint = card.cta ? `<div class="hint">${esc(card.cta)}</div>` : '';
      const store = esc(card.store || card.url || 'Google Play에서 ‘머니핏 가계부’ 검색')
        .replace(/머니핏 가계부/g, '<span class="brand">머니핏 가계부</span>');
      return `<div class="logo">${mark} ${esc(card.brand || '머니핏 가계부')}</div>
        <div><h1>${rich(card.title)}</h1><p class="sub">${rich(card.sub)}</p></div>
        <div class="fcard">${feats}</div>
        <div>${hint}<div class="btn">${store}</div></div>`;
    }
    default:
      throw new Error(`Unknown card type: ${card.type}`);
  }
}

export const html = (card, meta) =>
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>${STYLE}</style></head>` +
  `<body class="${card.type}">${body(card, meta)}</body></html>`;

// 브라우저가 이유 없이 화면을 못 찍는 일이 있다("Unable to capture screenshot", 2026-12-28) — 새 브라우저로 다시 그린다.
export async function withRetry(run, { retries = 3, waitMs = 2000 } = {}) {
  for (let n = 0; ; n++) {
    try { return await run(); } catch (e) {
      if (n >= retries) throw e;
      console.warn(`⚠️ 그리기 실패, 다시 시도 ${n + 1}/${retries}: ${String(e?.message ?? e).split('\n')[0]}`);
      await new Promise((done) => setTimeout(done, waitMs));
    }
  }
}

async function drawCards(pages, outDir) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    for (const [i, content] of pages.entries()) {
      await page.setContent(content, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      const file = join(outDir, `card-${String(i + 1).padStart(2, '0')}.png`);
      await page.screenshot({ path: file });
      console.log('✓', file);
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

async function renderFile(jsonPath) {
  const data = JSON.parse(readFileSync(jsonPath, 'utf-8'));
  const issue = data.issue || basename(jsonPath, '.json');
  // issue 는 폴더 이름과 명령 인자로 쓰인다 — 글자·숫자·하이픈·밑줄만.
  if (!/^[0-9A-Za-z가-힣_-]+$/.test(issue)) throw new Error(`issue 에 쓸 수 없는 글자가 있다: ${JSON.stringify(issue)}`);
  const outDir = join('output', issue);
  const total = data.cards.length;
  // 내용 오류는 여기서 바로 멈춘다(다시 그려도 같다) — 다시 시도는 브라우저 일에만.
  const pages = data.cards.map((card, i) => html(card, { label: data.label || '머니핏 머니 클래스', n: i + 1, total }));
  await withRetry(() => drawCards(pages, outDir));
  // 발행용 본문 캡션 텍스트도 같이 출력 (인스타/스레드 붙여넣기용)
  if (data.caption) {
    const f = join(outDir, 'caption.txt');
    writeFileSync(f, data.caption.trimEnd() + '\n'); console.log('✓', f);
  }
  if (data.captionThreads) {
    const f = join(outDir, 'caption-threads.txt');
    writeFileSync(f, data.captionThreads.trimEnd() + '\n'); console.log('✓', f);
  }
  return { issue, total };
}

async function main() {
  const arg = process.argv[2];
  const files = arg
    ? [arg]
    : readdirSync('content').filter(f => f.endsWith('.json')).map(f => join('content', f));
  if (!files.length) { console.error('No content JSON found.'); process.exit(1); }
  for (const f of files) await renderFile(f);
  console.log('Done.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
