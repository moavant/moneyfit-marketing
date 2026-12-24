#!/usr/bin/env node
// 워크플로·게시 도구의 안전 규칙을 지키는 시험. 네트워크·토큰 불필요(가짜 서버·가짜 명령으로 돌린다).
// 실행: node scripts/__tests__/workflows.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DIR = join(ROOT, '.github', 'workflows');
const workflows = readdirSync(DIR).filter((f) => f.endsWith('.yml'))
  .map((name) => ({ name, text: readFileSync(join(DIR, name), 'utf8') }));
const text = (name) => workflows.find((w) => w.name === name)?.text ?? '';

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); console.log(`✅ ${name}`); pass++; }
  catch (e) { console.error(`❌ ${name}\n   ${e.message}`); process.exitCode = 1; }
};

/** 셸 주석을 뺀 run: 블록들 — [{ name(스텝 이름), script }] */
function runBlocks(yml) {
  const lines = yml.split('\n');
  const blocks = [];
  let step = '';
  for (let i = 0; i < lines.length; i++) {
    const named = lines[i].match(/^\s*- name:\s*(.+)$/);
    if (named) step = named[1].trim();
    const m = lines[i].match(/^(\s*)(?:- )?run:\s*(.*)$/);
    if (!m) continue;
    const body = [];
    if (/^[|>]/.test(m[2])) {
      while (i + 1 < lines.length && (lines[i + 1].trim() === '' || lines[i + 1].search(/\S/) > m[1].length)) body.push(lines[++i]);
    } else body.push(m[2]);
    const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
    const script = body.map((l) => l.slice(indent)).filter((l) => !/^\s*#/.test(l)).join('\n');
    blocks.push({ name: step, script });
  }
  return blocks;
}

for (const { name, text: yml } of workflows) {
  await t(`${name}: 깃허브 값을 명령에 바로 끼워 넣지 않는다(env 로만)`, () => {
    for (const b of runBlocks(yml)) assert.ok(!b.script.includes('${{'), `스텝 "${b.name}" 의 run 안에 \${{ }} 가 있다`);
  });
  await t(`${name}: 외부 도구를 커밋 번호로 고정한다`, () => {
    for (const [, ref] of yml.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) assert.match(ref, /@[0-9a-f]{40}$/);
  });
  await t(`${name}: 토큰 권한을 맨 위에 적는다`, () => assert.match(yml, /^permissions:/m));
  await t(`${name}: 잠금 파일대로만 설치하고, 확인 안 한 압축 파일을 받지 않는다`, () => {
    for (const b of runBlocks(yml)) {
      assert.ok(!/\bnpm (install|i)\b/.test(b.script), `스텝 "${b.name}" 이 npm install 을 쓴다`);
      assert.ok(!/\b(curl|wget)\b[^\n]*\.(zip|tgz|tar\.gz)/.test(b.script), `스텝 "${b.name}" 이 압축 파일을 바로 받는다`);
    }
  });
}

await t('댓글 답글은 백엔드가 맡는다 — 옛 도구를 여기에 되살리지 않는다', () => {
  for (const f of ['.github/workflows/reply-threads-comments.yml', 'scripts/reply-comments.mjs', 'state/threads-replies.json']) {
    assert.ok(!existsSync(join(ROOT, f)), `${f} 가 남아 있다`);
  }
});

// ---------------------------------------------------------------------------
// 게시 도구 — 가짜 인스타 서버로 끝까지 돌려 본다
// ---------------------------------------------------------------------------
const TOKEN = 'FAKE-IG-TOKEN-123';

function runPoster(script, args, prepare = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mf-post-'));
  const log = join(dir, 'requests.jsonl');
  writeFileSync(log, '');
  writeFileSync(join(dir, 'fake.mjs'), `
import { appendFileSync } from 'node:fs';
globalThis.setTimeout = ((real) => (fn, _ms, ...a) => real(fn, 0, ...a))(globalThis.setTimeout);
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), headers = Object.fromEntries(new Headers(init.headers));
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ method: init.method || 'GET', url: String(u), headers, body: init.body ? String(init.body) : '' }) + '\\n');
  if (u.hostname !== 'graph.instagram.com') return { ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), json: async () => ({}) };
  const sent = headers.authorization === 'Bearer ${TOKEN}' || new URLSearchParams(String(init.body || '')).get('access_token') === '${TOKEN}'
    || u.searchParams.get('access_token') === '${TOKEN}';
  if (!sent) return { ok: false, status: 400, headers: new Headers(), json: async () => ({ error: { code: 190, message: 'no token' } }) };
  const p = u.pathname.split('/').pop();
  const body = p === 'me' ? { user_id: '77', username: 'moneyfit.moavant' } : init.method === 'POST' ? { id: 'c1' }
    : { status_code: 'FINISHED', permalink: 'https://example.com/p' };
  return { ok: true, status: 200, headers: new Headers(), json: async () => body };
};`);
  prepare(dir);
  const r = spawnSync(process.execPath, ['--import', join(dir, 'fake.mjs'), join(ROOT, script), ...args(dir)], {
    encoding: 'utf8', env: { PATH: process.env.PATH, IG_ACCESS_TOKEN: TOKEN, VIDEO_URL: 'https://cdn.example.com/v.mp4' },
  });
  const requests = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, screen: r.stdout + r.stderr, requests };
}

const checkRequests = ({ status, screen, requests }) => {
  assert.equal(status, 0, screen);
  assert.match(screen, /게시 완료/);
  assert.ok(requests.some((r) => r.url.endsWith('/media_publish')), '게시 요청이 없다');
  assert.ok(requests.filter((r) => r.method === 'GET' && r.url.includes('graph.instagram.com')).length >= 2);
  assert.ok(!screen.includes(TOKEN), '화면에 접속키가 남았다');
  for (const r of requests) {
    assert.ok(!r.url.includes(TOKEN), `주소에 접속키가 실렸다: ${r.url.split('?')[0]}`);
    if (!r.url.includes('graph.instagram.com')) assert.ok(!JSON.stringify(r).includes(TOKEN), '다른 곳에 접속키를 보냈다');
  }
};

await t('post-instagram: 접속키를 주소에 싣지 않고 카드 두 장을 게시한다', () => {
  checkRequests(runPoster('post-instagram.mjs', (d) => [join(d, 'out'), 'https://cdn.example.com/x'], (d) => {
    mkdirSync(join(d, 'out'));
    for (const f of ['card-01.png', 'card-02.png']) writeFileSync(join(d, 'out', f), '');
    writeFileSync(join(d, 'out', 'caption.txt'), '본문\n#태그');
  }));
});

await t('post-reel: 접속키를 주소에 싣지 않고 릴스를 게시한다', () => {
  checkRequests(runPoster('post-reel.mjs', (d) => [join(d, 'r.json'), join(d, 'v.mp4')], (d) => {
    writeFileSync(join(d, 'r.json'), JSON.stringify({ caption: '본문' }));
    writeFileSync(join(d, 'v.mp4'), 'x');
  }));
});

// ---------------------------------------------------------------------------
// 접속키 갱신 — 워크플로의 셸을 그대로 꺼내 가짜 curl·gh 로 돌린다
// ---------------------------------------------------------------------------
function runRefresh({ igUser = 'moneyfit.moavant', thUser = 'moneyfit.moavant', igFails = false } = {}) {
  const yml = text('refresh-ig-token.yml');
  const script = runBlocks(yml).find((b) => b.name.startsWith('접속키 갱신')).script;
  const expected = yml.match(/EXPECTED_USERNAME:\s*(\S+)/)?.[1] ?? '';
  const dir = mkdtempSync(join(tmpdir(), 'mf-refresh-'));
  // 가짜 curl: 받은 인자를 적고, 표준 입력까지 합쳐 어느 요청인지 답한다.
  writeFileSync(join(dir, 'curl'), `#!/bin/bash
printf '%s\\n' "$*" >> '${dir}/curl-args.txt'
IN=""; case "$*" in *@-*) IN=$(cat);; esac
case "$*" in
  *graph.instagram.com*refresh_access_token*) ${igFails ? `echo '{"error":{"message":"expired"}}'` : `echo '{"access_token":"NEW-IG","expires_in":5184000}'`} ;;
  *graph.threads.net*refresh_access_token*) echo '{"access_token":"NEW-TH","expires_in":5184000}' ;;
  *graph.instagram.com*/me*) echo '{"username":"${igUser}"}' ;;
  *graph.threads.net*/me*) echo '{"username":"${thUser}"}' ;;
esac
printf '%s\\n' "$IN" >> '${dir}/curl-stdin.txt'
`);
  writeFileSync(join(dir, 'gh'), `#!/bin/bash
printf '%s=%s\\n' "$3" "$(cat)" >> '${dir}/saved.txt'
`);
  for (const f of ['curl', 'gh']) chmodSync(join(dir, f), 0o755);
  const r = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { PATH: `${dir}${delimiter}${process.env.PATH}`, IG_ACCESS_TOKEN: 'OLD-IG', THREADS_ACCESS_TOKEN: 'OLD-TH', GH_PAT: 'PAT', REPO: 'o/r', EXPECTED_USERNAME: expected },
  });
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  const out = { status: r.status, screen: r.stdout + r.stderr, args: read('curl-args.txt'), saved: read('saved.txt') };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

await t('접속키 갱신: 두 채널 모두 새 값을 저장하고, 접속키를 명령 인자에 싣지 않는다', () => {
  const r = runRefresh();
  assert.equal(r.status, 0, r.screen);
  assert.deepEqual(r.saved.trim().split('\n'), ['IG_ACCESS_TOKEN=NEW-IG', 'THREADS_ACCESS_TOKEN=NEW-TH']);
  assert.ok(!/OLD-IG|OLD-TH|NEW-IG|NEW-TH/.test(r.args), '명령 인자에 접속키가 있다');
  assert.match(r.screen, /::add-mask::NEW-IG/);
});

await t('접속키 갱신: 우리 계정이 아니면 저장하지 않고 빨간불로 끝낸다(다른 채널은 계속)', () => {
  const r = runRefresh({ igUser: 'someone.else' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.saved.trim().split('\n'), ['THREADS_ACCESS_TOKEN=NEW-TH']);
});

await t('접속키 갱신: 갱신에 실패하면 옛 값을 다시 쓰지 않고 빨간불로 알린다', () => {
  const r = runRefresh({ igFails: true });
  assert.notEqual(r.status, 0);
  assert.deepEqual(r.saved.trim().split('\n'), ['THREADS_ACCESS_TOKEN=NEW-TH']);
});

console.log(`\n${pass}개 통과`);
