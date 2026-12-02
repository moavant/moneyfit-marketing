#!/usr/bin/env node
// 인스타그램 릴스 자동 게시 — reels/<issue>.json(캡션·표지 시점) + mp4 → 릴스 게시
// 사용: node post-reel.mjs <reels/<issue>.json> <영상.mp4> [--dry-run]
//   --dry-run: 업로드·처리(FINISHED)까지만 확인하고 게시하지 않는다(컨테이너는 24시간 뒤 자동 만료).
// 환경변수: IG_ACCESS_TOKEN(필수, 절대 출력하지 않음) · VIDEO_URL(선택 — 이어 올리기가 막히면 이 주소로 대신 올림)
// 결과: 마지막 줄에 `RESULT {"mediaId","permalink"}` 를 찍는다(워크플로가 읽음).
import { readFileSync, statSync } from 'node:fs';

const TOKEN = process.env.IG_ACCESS_TOKEN;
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

// access_token 은 query/body 에만 넣고 응답 본문만 출력한다(토큰 노출 방지).
async function api(method, path, params = {}) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const url = new URL(`${GRAPH}/${VER}/${path}`);
    const form = new URLSearchParams({ ...params, access_token: TOKEN });
    try {
      let res;
      if (method === 'GET') {
        for (const [k, v] of form) url.searchParams.set(k, v);
        res = await fetch(url);
      } else {
        res = await fetch(url, { method: 'POST', body: form });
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

// 이어 올리기(resumable): 영상 파일을 인스타 업로드 서버로 바로 보낸다(공개 주소 필요 없음).
async function uploadResumable(igId, base) {
  const c = await api('POST', `${igId}/media`, { ...base, upload_type: 'resumable' });
  const uri = c.uri || `https://rupload.facebook.com/ig-api-upload/${VER}/${c.id}`;
  const buf = readFileSync(videoPath);
  const res = await fetch(uri, {
    method: 'POST',
    headers: { Authorization: `OAuth ${TOKEN}`, offset: '0', file_size: String(buf.length) },
    body: buf,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) {
    throw new Error(`영상 올리기 실패: ${json?.debug_info?.message || json?.error?.message || ('HTTP ' + res.status)}`);
  }
  return c.id;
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

let creationId;
try {
  creationId = await uploadResumable(IGID, base);
  console.log('  · 이어 올리기 완료');
} catch (e) {
  if (!process.env.VIDEO_URL) throw e;
  console.error(`  · 이어 올리기 실패(${e.message}) → 공개 주소로 다시 시도`);
  creationId = (await api('POST', `${IGID}/media`, { ...base, video_url: process.env.VIDEO_URL })).id;
}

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
