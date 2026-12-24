#!/usr/bin/env node
// 인스타그램 자동 게시 — 렌더된 카드(card-*.png) + caption.txt → 캐러셀(또는 단일) 게시
// 사용: node post-instagram.mjs <output/<issue> 디렉터리> <이미지 공개 base URL>
// 환경변수: IG_ACCESS_TOKEN (필수) — 절대 로그에 출력하지 않는다.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const TOKEN = (process.env.IG_ACCESS_TOKEN || '').trim();
const GRAPH = 'https://graph.instagram.com';
const VER = 'v21.0';

const [dir, baseUrl] = process.argv.slice(2);
if (!TOKEN) { console.error('✗ IG_ACCESS_TOKEN 환경변수가 없습니다.'); process.exit(1); }
if (!dir || !baseUrl) { console.error('사용: node post-instagram.mjs <issueDir> <baseUrl>'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SUS-230(P-19): 채널별 유입 계측.
//   인스타 캡션은 URL 이 클릭되지 않으므로 링크를 본문에 넣지 않는다. 대신 프로필 링크
//   (= moavant.com/mfAd/bio, Play 설치 referrer 에 utm_source=linkinbio)로 유도하는 한 줄을 보강한다.
//   🔴 'Google Play 검색' CTA 는 제거하지 않는다 — Play 검색 유입이 2026-08-30 스토어 문안
//   효과 측정의 판정 지표(DEC-126)이므로 없애면 측정 자체가 무너진다. 두 경로를 병행한다.
//   (/mfAd/ig 는 스토리 링크 스티커·광고용으로 예약 — 자동 게시 경로에서는 쓰지 않는다.)
const BIO_CTA = '📲 프로필 링크를 누르면 바로 설치할 수 있어요';
const IG_CAPTION_LIMIT = 2200;

// 해시태그 블록 바로 앞에 한 줄을 끼워 넣는다(해시태그가 없으면 맨 끝에 붙인다).
function withBioCta(text = '') {
  if (!text || /프로필 링크/.test(text)) return text;      // 이미 안내가 있으면 중복 금지
  const lines = text.split('\n');
  const tagAt = lines.findIndex((l) => /^\s*#/.test(l));
  const block = tagAt === -1
    ? [...lines, '', BIO_CTA]
    : [...lines.slice(0, tagAt), BIO_CTA, '', ...lines.slice(tagAt)];
  const out = block.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return [...out].length <= IG_CAPTION_LIMIT ? out : text;  // 한도 초과 시 원문 유지
}

// 접속키는 주소에 싣지 않는다 — 읽기는 머리글로, 쓰기는 본문으로 보내고 응답 본문만 출력한다.
async function api(method, path, params = {}) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const url = new URL(`${GRAPH}/${VER}/${path}`);
    let res, json;
    try {
      if (method === 'GET') {
        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
        res = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } });
      } else {
        res = await fetch(url, { method: 'POST', body: new URLSearchParams({ ...params, access_token: TOKEN }) });
      }
      json = await res.json().catch(() => ({}));
      if (res.ok) return json;
      const code = json?.error?.code;
      const transient = res.status >= 500 || [1, 2, 4, 613].includes(code);
      if (attempt < 4 && transient) {
        console.error(`  · 일시 오류 재시도 ${attempt}/3 (${json?.error?.message || res.status})`);
        await sleep(4000 * attempt);
        continue;
      }
      throw new Error(`API 실패 [${method} ${path}]: ${json?.error?.message || ('HTTP ' + res.status)}`);
    } catch (e) {
      if (attempt < 4 && e.name === 'TypeError') { // 네트워크 오류
        console.error(`  · 네트워크 재시도 ${attempt}/3`);
        await sleep(4000 * attempt);
        continue;
      }
      throw e;
    }
  }
}

// 이미지 공개 URL 이 실제로 200(image/*)으로 뜰 때까지 대기 (raw CDN 전파 대기)
async function waitForUrl(u, maxMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const r = await fetch(u, { method: 'GET' });
      if (r.ok && (r.headers.get('content-type') || '').startsWith('image/')) return;
    } catch { /* 재시도 */ }
    await sleep(3000);
  }
  throw new Error(`이미지 공개 URL이 뜨지 않습니다: ${u}`);
}

// 컨테이너 처리 완료 대기 (이미지는 보통 즉시 FINISHED)
async function waitReady(creationId, maxMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const s = await api('GET', creationId, { fields: 'status_code' });
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR') throw new Error('미디어 처리 실패(ERROR)');
    await sleep(3000);
  }
  throw new Error('미디어 처리 시간 초과');
}

// 1) 인스타 사용자 ID
const me = await api('GET', 'me', { fields: 'user_id,username' });
const IGID = me.user_id || me.id;
if (!IGID) throw new Error('인스타 사용자 ID를 가져오지 못했습니다(토큰 권한 확인).');
console.log(`인스타 계정: @${me.username || '?'} (id ${IGID})`);

// 2) 카드 이미지 목록 (card-01.png, card-02.png ...)
const cards = readdirSync(dir).filter((f) => /^card-\d+\.png$/.test(f)).sort();
if (!cards.length) { console.error(`✗ ${dir} 에 card-*.png 가 없습니다.`); process.exit(1); }
const urls = cards.map((f) => `${baseUrl}/${f}`);
console.log(`카드 ${urls.length}장`);

// 3) 캡션(본문 + 해시태그)
let caption = '';
try { caption = readFileSync(join(dir, 'caption.txt'), 'utf-8').trim(); } catch { /* 캡션 없으면 빈 본문 */ }
caption = withBioCta(caption); // SUS-230: 프로필 링크 유도 한 줄 보강(해시태그 앞)

// 4) 첫 이미지가 공개로 뜰 때까지 대기
await waitForUrl(urls[0]);

// 5) 컨테이너 생성
let creationId;
if (urls.length === 1) {
  const c = await api('POST', `${IGID}/media`, { image_url: urls[0], caption });
  creationId = c.id;
} else {
  const children = [];
  for (const u of urls) {
    const item = await api('POST', `${IGID}/media`, { image_url: u, is_carousel_item: 'true' });
    children.push(item.id);
    console.log(`  · 캐러셀 아이템 ${children.length}/${urls.length}`);
  }
  const car = await api('POST', `${IGID}/media`, {
    media_type: 'CAROUSEL', children: children.join(','), caption,
  });
  creationId = car.id;
}

// 6) 처리 완료 대기 후 게시
await waitReady(creationId);
const pub = await api('POST', `${IGID}/media_publish`, { creation_id: creationId });
console.log(`✅ 인스타 게시 완료! media id: ${pub.id}`);
