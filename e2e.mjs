// End-to-end test: boots a real server on a temp dir and exercises auth, RBAC, uploads, publishing and a full 2-player game.
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';

const PORT = 3999, BASE = `http://localhost:${PORT}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-'));
const srv = spawn('node', ['src/index.js'], { env: { ...process.env, PORT, DATA_DIR: dir, ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'correct-horse-battery' }, stdio: 'pipe' });
srv.stderr.on('data', (d) => process.stderr.write(d));
await new Promise((r) => srv.stdout.on('data', (d) => /on :/.test(String(d)) && r()));

function wav(fn, secs = 2, sr = 16000) {
  const n = secs * sr, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  let ph = 0;
  for (let i = 0; i < n; i++) { const t = i / sr; ph += 2 * Math.PI * fn(t) / sr; b.writeInt16LE(Math.round(Math.sin(ph) * 12000 * Math.min(1, t * 8, (secs - t) * 8)), 44 + i * 2); }
  return b;
}
const ref = wav((t) => 200 + 60 * Math.sin(t * 3));       // wobbly pitch
const same = wav((t) => 200 + 60 * Math.sin(t * 3));
const wrong = wav((t) => 120 + 120 * t);                 // rising pitch, different shape
const j = async (p, o = {}) => { const r = await fetch(BASE + p, o); return { s: r.status, j: await r.json().catch(() => null) }; };
const auth = (t, extra = {}) => ({ headers: { Authorization: 'Bearer ' + t, ...extra } });
let ok = 0; const pass = (m) => console.log('  ✓', m, ++ok && '');

try {
  // --- auth & RBAC ---
  assert.equal((await j('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: 'nope' }) })).s, 401); pass('wrong admin password rejected');
  const { j: login } = await j('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: 'correct-horse-battery' }) });
  assert.ok(login.token); pass('admin login');
  const guest = async (name) => (await j('/api/guest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) })).j;
  const g1 = await guest('Ann'), g2 = await guest('Bob');
  assert.equal((await j('/api/admin/packs', auth(g1.token))).s, 403); pass('player token cannot reach admin API');
  assert.equal((await j('/api/admin/packs')).s, 403); pass('anonymous cannot reach admin API');
  assert.equal((await j('/api/admin/packs', { method: 'POST', ...auth(g1.token, { 'content-type': 'application/json' }), body: '{"name":"x"}' })).s, 403); pass('player cannot create pack');
  assert.equal((await j('/api/admin/packs', auth('a.b.c'))).s, 403); pass('forged token rejected');

  // --- pack lifecycle ---
  assert.deepEqual((await j('/api/packs')).j, []); pass('no packs visible before admin uploads anything');
  const pk = (await j('/api/admin/packs', { method: 'POST', ...auth(login.token, { 'content-type': 'application/json' }), body: '{"name":"Test Pack"}' })).j;
  assert.equal((await j(`/api/admin/packs/${pk.id}`, { method: 'PATCH', ...auth(login.token, { 'content-type': 'application/json' }), body: '{"published":true}' })).s, 400); pass('cannot publish empty pack');
  const up = async (buf, name) => { const fd = new FormData(); fd.append('files', new Blob([buf]), name); return fetch(`${BASE}/api/admin/packs/${pk.id}/clips`, { method: 'POST', body: fd, ...auth(login.token) }); };
  assert.equal((await up(Buffer.from('this is not audio at all, really'), 'evil.mp3')).status, 400); pass('fake .mp3 rejected by content check');
  const r = await up(ref, 'wobble.wav'); assert.equal(r.status, 201); const clip = (await r.json()).pack.clips[0]; assert.equal(clip.file, undefined); pass('real WAV accepted, file path not leaked');
  assert.equal((await j('/api/packs')).j.length, 0); pass('unpublished pack hidden from players');
  assert.equal((await fetch(`${BASE}/api/audio/${clip.id}?t=${g1.token}`)).status, 404); pass('player cannot stream unpublished clip');
  assert.equal((await fetch(`${BASE}/api/audio/${clip.id}?t=${login.token}`)).status, 200); pass('admin can preview unpublished clip');
  await j(`/api/admin/packs/${pk.id}`, { method: 'PATCH', ...auth(login.token, { 'content-type': 'application/json' }), body: '{"published":true}' });
  assert.equal((await j('/api/packs')).j.length, 1); assert.equal((await fetch(`${BASE}/api/audio/${clip.id}?t=${g1.token}`)).status, 200); pass('published pack visible + playable for players');

  // --- real-time game ---
  const sock = (g) => new Promise((res) => { const s = io(BASE, { auth: { token: g.token }, transports: ['websocket'] }); s.state = null; s.on('room:state', (x) => (s.state = x)); s.on('connect', () => res(s)); });
  const [a, b] = await Promise.all([sock(g1), sock(g2)]);
  const call = (s, ev, p) => new Promise((res) => s.emit(ev, p, res));
  const waitFor = (fn, ms = 20000) => new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { if (fn()) { clearInterval(i); res(); } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('timeout')); } }, 50); });
  const { code } = await call(a, 'room:create', { name: 'Ann', avatar: '🦊' });
  assert.ok((await call(b, 'room:join', { code, name: 'Bob', avatar: '🐸' })).ok); pass('create + join room via code');
  assert.equal((await call(a, 'host:start')).ok, false); pass('cannot start before everyone ready / pack chosen');
  assert.equal((await call(b, 'host:settings', { packId: pk.id })).ok, false); pass('non-host cannot change settings');
  assert.ok((await call(a, 'host:settings', { packId: pk.id, rounds: 1 })).ok);
  await call(b, 'player:ready', true);
  assert.ok((await call(a, 'host:start')).ok); pass('host starts game');
  await waitFor(() => a.state.phase === 'record'); pass('listen → record phase driven by server timer');
  const t0 = Date.now(); assert.ok(a.state.endsAt > t0);
  await Promise.all([call(a, 'round:submit', same), call(b, 'round:submit', wrong)]);
  await waitFor(() => a.state.phase === 'results'); const rows = a.state.results.rows;
  console.log('    scores:', rows.map((x) => `${x.name}=${x.similarity}(+${x.bonus})`).join('  '));
  const ann = rows.find((x) => x.name === 'Ann'), bob = rows.find((x) => x.name === 'Bob');
  assert.ok(ann.similarity >= 85, 'matching voice should score high'); assert.ok(bob.similarity < ann.similarity - 25, 'wrong voice should score clearly lower'); pass('server-side voice comparison ranks matching voice above wrong one');
  await waitFor(() => a.state.phase === 'over', 15000); assert.equal(a.state.final[0].name, 'Ann'); pass('final leaderboard');
  console.log(`\nALL ${ok} CHECKS PASSED`);
  a.close(); b.close();
} catch (e) { console.error('\nFAILED:', e); process.exitCode = 1; } finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
