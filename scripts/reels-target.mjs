#!/usr/bin/env node
// 릴스 게시 대상 고르기 — publish-reels.yml 이 부른다.
// 환경변수: INPUT_ISSUE(수동 실행 때 issue 또는 reels/x.json) · DRY_RUN('true'면 이미 게시한 것도 시험 허용)
// 출력(GITHUB_OUTPUT): found=true|false · issue · file · slot · late(어제 슬롯을 늦게 올림) · posted_recent
import { readFileSync, readdirSync, existsSync, appendFileSync } from 'node:fs';

const out = (k, v) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  console.log(`${k}=${v}`);
};
const posted = existsSync('state/reels-posted.json')
  ? JSON.parse(readFileSync('state/reels-posted.json', 'utf8')) : {};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()); // YYYY-MM-DD
const dry = process.env.DRY_RUN === 'true';
const input = (process.env.INPUT_ISSUE || '').trim();

const all = existsSync('reels')
  ? readdirSync('reels').filter((f) => f.endsWith('.json')).sort().map((f) => {
    const m = JSON.parse(readFileSync(`reels/${f}`, 'utf8'));
    return { file: `reels/${f}`, issue: m.issue, slot: m.slot };
  }) : [];

// 어제(KST)까지 본다 — GitHub 예약 실행이 12시간 늦게 떠 날짜를 넘기면 그날 릴스를 못 찾았다(2026-12-08 2화).
// 오늘 슬롯을 먼저, 없으면 어제 슬롯 중 아직 안 올린 것을 늦게라도 올린다.
const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' })
  .format(new Date(Date.now() - 24 * 3600 * 1000));
const recent = (r) => r.slot === today || r.slot === yesterday;

let pick;
if (input) {
  const key = input.replace(/^reels\//, '').replace(/\.json$/, '');
  pick = all.find((r) => r.issue === key || r.file === `reels/${key}.json`);
  if (!pick) { console.error(`✗ ${input} 에 맞는 reels/*.json 이 없습니다.`); process.exit(1); }
} else {
  pick = all.find((r) => r.slot === today && !posted[r.issue])
    || all.find((r) => r.slot === yesterday && !posted[r.issue]);
}

// 오늘·어제 슬롯을 이미 올렸는지(늦게 뜬 예비 실행이 '오늘 릴스 없음' 경고를 잘못 보내지 않게)
out('posted_recent', all.some((r) => recent(r) && posted[r.issue]) ? 'true' : 'false');
if (!pick) { console.log(`오늘(${today})·어제(${yesterday}) 게시할 릴스 없음`); out('found', 'false'); process.exit(0); }
if (posted[pick.issue] && !dry) {
  console.log(`이미 게시됨: ${pick.issue} (${posted[pick.issue].permalink || ''}) — 중복 게시 안 함`);
  out('found', 'false');
  process.exit(0);
}
if (!/^[a-z0-9-]+$/.test(pick.issue)) { console.error(`✗ issue 는 영문 소문자·숫자·하이픈만: ${pick.issue}`); process.exit(1); }
out('found', 'true');
out('issue', pick.issue);
out('file', pick.file);
out('slot', pick.slot);
out('late', pick.slot < today ? 'true' : 'false');
