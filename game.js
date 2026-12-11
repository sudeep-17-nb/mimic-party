import { Server } from 'socket.io';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { verifyToken } from './auth.js';
import { getReference, scoreRecording } from './audio.js';

const MAX_PLAYERS = 8, MIN_PLAYERS = 2, GRACE_MS = 4000, RESULTS_MS = 10000, LISTEN_PAD_MS = 2500, REMOVE_MS = 45000;
const rooms = new Map();
const clean = (s, n, f = '') => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n) || f;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => { let c; do { c = Array.from({ length: 5 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join(''); } while (rooms.has(c)); return c; };
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const publishedPack = (id) => db.data.packs.find((p) => p.id === id && p.published && p.clips.length);

export function attachGame(httpServer) {
  const io = new Server(httpServer, {
    cors: config.corsOrigins.length ? { origin: config.corsOrigins } : undefined,
    maxHttpBufferSize: 2e6,
  });

  io.use((socket, next) => {
    const u = verifyToken(socket.handshake.auth?.token);
    if (!u) return next(new Error('unauthorized'));
    socket.data.user = u; next();
  });

  const leaderboard = (room) => [...room.players.values()].map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score }))
    .sort((a, b) => b.score - a.score);

  const snapshot = (room) => ({
    now: Date.now(), code: room.code, hostId: room.hostId, isPublic: room.isPublic, phase: room.phase,
    packId: room.packId, packName: publishedPack(room.packId)?.name ?? null, rounds: room.rounds,
    round: room.round, totalRounds: room.queue.length, endsAt: room.endsAt, clip: room.clip,
    results: room.results, final: room.phase === 'over' ? leaderboard(room) : null,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, ready: p.ready, score: p.score, connected: p.connected, submitted: room.submissions.has(p.id) })),
  });
  const push = (room) => io.to(room.code).emit('room:state', snapshot(room));
  const clearTimer = (room) => { clearTimeout(room.timer); room.timer = null; };

  function destroyIfEmpty(room) { if (!room.players.size) { clearTimer(room); rooms.delete(room.code); return true; } return false; }

  function removePlayer(room, id) {
    const p = room.players.get(id); if (!p) return;
    clearTimeout(p.removeTimer); room.players.delete(id);
    if (destroyIfEmpty(room)) return;
    if (room.hostId === id) room.hostId = ([...room.players.values()].find((x) => x.connected) || [...room.players.values()][0]).id;
    if (room.phase !== 'lobby' && room.phase !== 'over' && room.players.size < MIN_PLAYERS) return endGame(room);
    if (room.phase === 'record') maybeCloseEarly(room);
    push(room);
  }

  // ---- game flow ----
  function startGame(room) {
    const pack = publishedPack(room.packId);
    room.queue = shuffle(pack.clips).slice(0, Math.min(room.rounds, pack.clips.length));
    room.round = 0; room.results = null;
    for (const p of room.players.values()) p.score = 0;
    beginRound(room);
  }

  function beginRound(room) {
    room.round += 1;
    const c = room.queue[room.round - 1];
    room.clipFull = c; room.clip = { id: c.id, duration: c.duration };
    room.submissions = new Map(); room.results = null;
    room.phase = 'listen'; room.endsAt = Date.now() + c.duration * 1000 + LISTEN_PAD_MS;
    clearTimer(room); room.timer = setTimeout(() => beginRecord(room), room.endsAt - Date.now());
    push(room);
  }

  function beginRecord(room) {
    const ms = Math.max(5000, (room.clipFull.duration + 2) * 1000);
    room.phase = 'record'; room.endsAt = Date.now() + ms;
    const token = room.round; clearTimer(room);
    room.timer = setTimeout(() => closeRound(room, token), ms + GRACE_MS);
    push(room);
  }

  function maybeCloseEarly(room) {
    const need = [...room.players.values()].filter((p) => p.connected);
    if (need.length && need.every((p) => room.submissions.has(p.id))) closeRound(room, room.round);
  }

  async function closeRound(room, token) {
    if (room.phase !== 'record' || room.round !== token) return;
    clearTimer(room); room.phase = 'scoring'; push(room);
    const clip = room.clipFull;
    let ref = null;
    try { ref = await getReference(clip, path.join(config.audioDir, clip.file), fs); } catch (e) { console.error('ref failed', e); }
    const rows = [];
    for (const p of room.players.values()) {
      const buf = room.submissions.get(p.id);
      rows.push({ id: p.id, name: p.name, avatar: p.avatar, similarity: buf?.length && ref ? await scoreRecording(buf, ref) : 0, submitted: !!buf?.length });
    }
    const top = Math.max(0, ...rows.map((r) => r.similarity));
    for (const r of rows) {
      r.bonus = top >= 40 && r.similarity === top ? 10 : 0; // best mimic bonus
      r.points = r.similarity + r.bonus;
      const pl = room.players.get(r.id); if (pl) pl.score += r.points;
    }
    rows.sort((a, b) => b.points - a.points);
    if (!room.players.size || room.round !== token) return;
    room.results = { title: clip.title, rows };
    room.phase = 'results'; room.endsAt = Date.now() + RESULTS_MS;
    room.timer = setTimeout(() => (room.round >= room.queue.length ? endGame(room) : beginRound(room)), RESULTS_MS);
    push(room);
  }

  function endGame(room) { clearTimer(room); room.phase = 'over'; room.endsAt = null; room.clip = null; push(room); }

  function backToLobby(room) {
    clearTimer(room); room.phase = 'lobby'; room.round = 0; room.queue = []; room.clip = null; room.clipFull = null;
    room.results = null; room.endsAt = null; room.submissions = new Map();
    for (const p of room.players.values()) { p.ready = p.id === room.hostId; p.score = 0; }
    push(room);
  }

  // ---- sockets ----
  io.on('connection', (socket) => {
    const user = socket.data.user;
    const reply = (cb, o) => typeof cb === 'function' && cb(o);
    const myRoom = () => rooms.get(socket.data.code);

    function join(room, profile) {
      if (room.players.has(user.sub)) {
        const p = room.players.get(user.sub); clearTimeout(p.removeTimer); p.connected = true;
      } else {
        room.players.set(user.sub, { id: user.sub, name: clean(profile?.name, 16, user.name || 'Player'), avatar: clean(profile?.avatar, 8, '😀'), ready: room.hostId === user.sub, score: 0, connected: true });
      }
      socket.data.code = room.code; socket.join(room.code); push(room);
    }
    function leave() {
      const room = myRoom(); if (!room) return;
      socket.leave(room.code); socket.data.code = null; removePlayer(room, user.sub);
    }
    const newRoom = (isPublic) => {
      const room = { code: newCode(), hostId: user.sub, isPublic: !!isPublic, phase: 'lobby', players: new Map(), packId: null, rounds: 5,
        round: 0, queue: [], clip: null, clipFull: null, results: null, endsAt: null, submissions: new Map(), timer: null };
      rooms.set(room.code, room); return room;
    };

    // auto-rejoin after reconnect
    for (const room of rooms.values()) if (room.players.has(user.sub)) { join(room); break; }

    socket.on('room:create', (p, cb) => {
      leave(); const room = newRoom(p?.isPublic); join(room, p); reply(cb, { ok: true, code: room.code });
    });
    socket.on('room:join', (p, cb) => {
      const room = rooms.get(clean(p?.code, 5).toUpperCase());
      if (!room) return reply(cb, { ok: false, error: 'Room not found' });
      if (!room.players.has(user.sub)) {
        if (room.phase !== 'lobby') return reply(cb, { ok: false, error: 'Game already started' });
        if (room.players.size >= MAX_PLAYERS) return reply(cb, { ok: false, error: 'Room is full (8 players max)' });
      }
      leave(); join(room, p); reply(cb, { ok: true, code: room.code });
    });
    socket.on('room:quick', (p, cb) => {
      leave();
      const open = [...rooms.values()].find((r) => r.isPublic && r.phase === 'lobby' && r.players.size < MAX_PLAYERS);
      const room = open || newRoom(true); join(room, p); reply(cb, { ok: true, code: room.code });
    });
    socket.on('room:leave', (_p, cb) => { leave(); reply(cb, { ok: true }); });

    socket.on('player:ready', (v, cb) => {
      const room = myRoom(), p = room?.players.get(user.sub);
      if (!p || room.phase !== 'lobby') return reply(cb, { ok: false });
      p.ready = !!v; push(room); reply(cb, { ok: true });
    });

    socket.on('host:settings', (s, cb) => {
      const room = myRoom();
      if (!room || room.hostId !== user.sub || room.phase !== 'lobby') return reply(cb, { ok: false, error: 'Host only' });
      if (s?.packId !== undefined) { if (s.packId && !publishedPack(s.packId)) return reply(cb, { ok: false, error: 'Pack not available' }); room.packId = s.packId || null; }
      if (s?.rounds !== undefined) room.rounds = Math.max(1, Math.min(7, Number(s.rounds) | 0 || 5));
      if (s?.isPublic !== undefined) room.isPublic = !!s.isPublic;
      push(room); reply(cb, { ok: true });
    });

    socket.on('host:start', (_p, cb) => {
      const room = myRoom();
      if (!room || room.hostId !== user.sub || room.phase !== 'lobby') return reply(cb, { ok: false, error: 'Host only' });
      if (room.players.size < MIN_PLAYERS) return reply(cb, { ok: false, error: `Need at least ${MIN_PLAYERS} players` });
      if (![...room.players.values()].every((p) => p.ready && p.connected)) return reply(cb, { ok: false, error: 'Everyone must be ready' });
      if (!publishedPack(room.packId)) return reply(cb, { ok: false, error: 'Choose a published audio pack first' });
      startGame(room); reply(cb, { ok: true });
    });

    socket.on('host:again', (_p, cb) => {
      const room = myRoom();
      if (!room || room.hostId !== user.sub || room.phase !== 'over') return reply(cb, { ok: false });
      backToLobby(room); reply(cb, { ok: true });
    });

    socket.on('round:submit', (data, cb) => {
      const room = myRoom();
      if (!room || room.phase !== 'record' || !room.players.has(user.sub) || room.submissions.has(user.sub)) return reply(cb, { ok: false });
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
      if (buf.length > 1.5e6) return reply(cb, { ok: false, error: 'Recording too large' });
      room.submissions.set(user.sub, buf.length > 1000 ? buf : Buffer.alloc(0));
      push(room); reply(cb, { ok: true }); maybeCloseEarly(room);
    });

    socket.on('disconnect', () => {
      const room = myRoom(); const p = room?.players.get(user.sub); if (!p) return;
      // another tab/socket of the same player may have taken over
      const still = [...(io.sockets.adapter.rooms.get(room.code) || [])].some((sid) => io.sockets.sockets.get(sid)?.data.user.sub === user.sub);
      if (still) return;
      p.connected = false;
      p.removeTimer = setTimeout(() => removePlayer(room, user.sub), room.phase === 'lobby' ? 8000 : REMOVE_MS);
      if (room.phase === 'record') maybeCloseEarly(room);
      push(room);
    });
  });
  return io;
}
