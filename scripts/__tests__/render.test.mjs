// 카드뉴스 렌더러 시험 — 브라우저 없이 카드 HTML 과 다시 시도만 본다.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { html, withRetry } from '../../render.mjs';

const meta = { label: '머니핏 머니 클래스', n: 1, total: 1 };
const visible = (h) => h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, '');

// 1) 목록 카드의 {강조} 는 강조 글씨가 되고, 태그는 글자로 남는다
{
  const h = html({ type: 'list', num: '02', title: '제목', items: ['{먼저 볼 것} — 설명 <b>'] }, meta);
  assert.ok(h.includes('<span class="hl">먼저 볼 것</span>'));
  assert.ok(h.includes('&lt;b&gt;'));
  assert.ok(!visible(h).includes('✕'));
}

// 2) 지금까지 만든 카드 전부 — 보이는 글에 중괄호가 남지 않는다
for (const f of readdirSync('content').filter((n) => n.endsWith('.json'))) {
  const { cards } = JSON.parse(readFileSync(`content/${f}`, 'utf8'));
  for (const c of cards) assert.ok(!/[{}]/.test(visible(html(c, meta))), `${f} ${c.type} 카드에 중괄호가 보인다`);
}

// 3) 다시 시도 — 두 번 실패해도 이어 가고, 세 번 다시 해도 안 되면 그 오류로 멈춘다
{
  const warn = console.warn; console.warn = () => {};
  let n = 0;
  assert.equal(await withRetry(async () => { if (++n < 3) throw new Error('Unable to capture screenshot'); return 'ok'; }, { waitMs: 0 }), 'ok');
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error('계속 실패'); }, { waitMs: 0 }), /계속 실패/);
  assert.equal(n, 4);
  console.warn = warn;
}

console.log('✅ render.test 통과');
