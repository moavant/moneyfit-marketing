#!/usr/bin/env node
// 인스타그램 릴스 자동 게시 — reels/<issue>.json(캡션·표지 시점) + mp4 → 릴스 게시
// 사용: node post-reel.mjs <reels/<issue>.json> <영상.mp4> [--dry-run]
//   --dry-run: 업로드·처리(FINISHED)까지만 확인하고 게시하지 않는다(컨테이너는 24시간 뒤 자동 만료).
// 환경변수: IG_ACCESS_TOKEN(필수, 절대 출력하지 않음) · VIDEO_URL(필수 — 인스타가 가져갈 영상 공개 주소, reel/<issue> 브랜치 raw)
//   인스타 로그인 API(graph.instagram.com)는 이어 올리기(upload_type=resumable)를 받지 않아(2026-12-02 시험: 'video_url is required')
//   공개 주소 방식만 쓴다. 영상 파일 인자는 크기 확인·기록용.
// 결과: 마지막 줄에 `RESULT {"mediaId","permalink"}` 를 찍는다(워크플로가 읽음).
import { readFileSync, statSync } from 'node:fs';

const TOKEN = (process.env.IG_ACCESS_TOKEN || '').trim();
const GRAPH = 'https://graph.instagram.com';
const VER = 'v21.0';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const [metaPath, videoPath] = args.filter((a) => !a.startsWith('--'));
if (!TOKEN) { console.error('✗ IG_ACCESS_TOKEN 환경변수가 없습니다.'); process.exit(1); }
if (!metaPath || !videoPath) { console.error('사용: node post-reel.mjs <reels/x.json> <video.mp4> [--dry-run]'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));

// 카드뉴스(post-instagram.mjs)와 같은 프로필 링크 유도 한 줄(SUS-230) — 해시태그 앞에 끼운다.
const BIO_CTA = '📲 프로필 링크를 누르면 바로 설치할 수 있어요';
function withBioCta(text = '') {
  if (!text || /프로필 링크/.test(text)) return text;
  const lines = text.split('\n');
  const tagAt = lines.findIndex((l) => /^\s*#/.test(l));
  const block = tagAt === -1 ? [...lines, '', BIO_CTA]
    : [...lines.slice(0, tagAt), BIO_CTA, '', ...lines.slice(tagAt)];
  const out = block.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return [...out].length <= 2200 ? out : text;
}

// 접속키는 주소에 싣지 않는다 — 읽기는 머리글로, 쓰기는 본문으로 보내고 응답 본문만 출력한다.
async function api(method, path, params = {}) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const url = new URL(`${GRAPH}/${VER}/${path}`);
    try {
      let res;
      if (method === 'GET') {
        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
        res = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } });
      } else {
        res = await fetch(url, { method: 'POST', body: new URLSearchParams({ ...params, access_token: TOKEN }) });
      }
      const json = await res.json().catch(() => ({}));
      if (res.ok) return json;
      const code = json?.error?.code;
      if (attempt < 4 && (res.status >= 500 || [1, 2, 4, 613].includes(code))) {
        console.error(`  · 일시 오류 재시도 ${attempt}/3 (${json?.error?.message || res.status})`);
        await sleep(4000 * attempt);
        continue;
      }
      throw new Error(`API 실패 [${method} ${path}]: ${json?.error?.message || ('HTTP ' + res.status)}`);
    } catch (e) {
      if (attempt < 4 && e.name === 'TypeError') { await sleep(4000 * attempt); continue; }
      throw e;
    }
  }
}

async function waitReady(id, maxMs = 15 * 60 * 1000) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < maxMs) {
    const s = await api('GET', id, { fields: 'status_code,status' });
    if (s.status_code !== last) { console.log(`  · 처리 상태: ${s.status_code}`); last = s.status_code; }
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
      throw new Error(`영상 처리 실패(${s.status_code}): ${s.status || ''}`);
    }
    await sleep(8000);
  }
  throw new Error('영상 처리 시간 초과(15분)');
}

const me = await api('GET', 'me', { fields: 'user_id,username' });
const IGID = me.user_id || me.id;
if (!IGID) throw new Error('인스타 사용자 ID를 가져오지 못했습니다(토큰 권한 확인).');
console.log(`인스타 계정: @${me.username || '?'} · 영상 ${(statSync(videoPath).size / 1e6).toFixed(1)}MB${DRY ? ' · 시험(게시 안 함)' : ''}`);

const base = {
  media_type: 'REELS',
  caption: withBioCta(String(meta.caption || '').trim()),
  share_to_feed: 'true',
};
if (Number.isFinite(meta.thumbOffsetMs)) base.thumb_offset = String(Math.round(meta.thumbOffsetMs));

if (!process.env.VIDEO_URL) { console.error('✗ VIDEO_URL 환경변수가 없습니다.'); process.exit(1); }
const creationId = (await api('POST', `${IGID}/media`, { ...base, video_url: process.env.VIDEO_URL })).id;
console.log('  · 컨테이너 생성 — 인스타가 영상을 가져가는 중');

await waitReady(creationId);
if (DRY) {
  console.log('✅ 시험 통과: 업로드·처리 완료(FINISHED). 게시는 하지 않았습니다.');
  console.log(`RESULT ${JSON.stringify({ mediaId: null, permalink: null, dryRun: true })}`);
  process.exit(0);
}

const pub = await api('POST', `${IGID}/media_publish`, { creation_id: creationId });
let permalink = null;
try { permalink = (await api('GET', pub.id, { fields: 'permalink' })).permalink || null; } catch { /* 링크는 없어도 됨 */ }
console.log(`✅ 릴스 게시 완료! media id: ${pub.id}`);
console.log(`RESULT ${JSON.stringify({ mediaId: pub.id, permalink })}`);
