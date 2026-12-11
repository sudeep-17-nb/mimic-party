import express from 'express';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';
import { signToken, verifyToken, bearer, requireAdmin } from './auth.js';
import { sniffType, decodeToMono16k, analyse, dropReference } from './audio.js';

export const api = express.Router();
api.use(express.json({ limit: '20kb' }));

const clean = (s, n, f = '') => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n) || f;
const uid = () => crypto.randomBytes(8).toString('hex');
const DUMMY = bcrypt.hashSync('not-a-real-password', 12);
const limiter = (max, windowMs = 15 * 60e3) => rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false });

// ---------- public ----------
api.post('/guest', limiter(60), (req, res) => {
  const name = clean(req.body?.name, 16, 'Player');
  const id = crypto.randomUUID();
  res.json({ id, name, token: signToken({ sub: id, name, role: 'player' }, '12h') });
});

// Players ONLY ever see published packs, and never see clip file names.
api.get('/packs', (_req, res) => {
  res.json(db.data.packs.filter((p) => p.published && p.clips.length)
    .map((p) => ({ id: p.id, name: p.name, description: p.description, clipCount: p.clips.length })));
});

api.get('/audio/:clipId', (req, res) => {
  const user = verifyToken(req.query.t || bearer(req));
  if (!user) return res.status(401).end();
  let found;
  for (const p of db.data.packs) { const c = p.clips.find((x) => x.id === req.params.clipId); if (c) { found = { p, c }; break; } }
  if (!found) return res.status(404).end();
  if (user.role !== 'admin' && !found.p.published) return res.status(404).end(); // hide unpublished
  res.sendFile(path.join(config.audioDir, found.c.file), {
    headers: { 'Content-Type': found.c.mime, 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' },
  });
});

// ---------- admin auth ----------
api.post('/admin/login', limiter(10), async (req, res) => {
  const { username, password } = req.body || {};
  const a = db.data.admins.find((x) => x.username === String(username));
  const ok = await bcrypt.compare(String(password ?? ''), a?.hash || DUMMY);
  if (!a || !ok) return res.status(401).json({ error: 'Invalid username or password' });
  res.json({ token: signToken({ sub: 'admin:' + a.username, name: a.username, role: 'admin' }, '8h'), username: a.username });
});

// ---------- admin (all behind requireAdmin) ----------
const admin = express.Router();
admin.use(requireAdmin);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxClipBytes, files: 20 } });
const pack = (id) => db.data.packs.find((p) => p.id === id);
const view = (p) => ({ ...p, clips: p.clips.map(({ file, ...c }) => c) });

admin.get('/packs', (_req, res) => res.json(db.data.packs.map(view)));

admin.post('/packs', (req, res) => {
  const name = clean(req.body?.name, 40);
  if (!name) return res.status(400).json({ error: 'Pack name required' });
  const p = { id: uid(), name, description: clean(req.body?.description, 160), published: false, createdAt: Date.now(), updatedAt: Date.now(), clips: [] };
  db.data.packs.push(p); db.save(); res.status(201).json(view(p));
});

admin.patch('/packs/:id', (req, res) => {
  const p = pack(req.params.id); if (!p) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  if (b.name !== undefined) { const n = clean(b.name, 40); if (!n) return res.status(400).json({ error: 'Name required' }); p.name = n; }
  if (b.description !== undefined) p.description = clean(b.description, 160);
  if (b.published !== undefined) {
    if (b.published && !p.clips.length) return res.status(400).json({ error: 'Add at least one clip before publishing' });
    p.published = !!b.published;
  }
  p.updatedAt = Date.now(); db.save(); res.json(view(p));
});

admin.delete('/packs/:id', async (req, res) => {
  const i = db.data.packs.findIndex((p) => p.id === req.params.id); if (i < 0) return res.status(404).json({ error: 'Not found' });
  const [p] = db.data.packs.splice(i, 1); db.save();
  await Promise.all(p.clips.map((c) => { dropReference(c.id); return fs.rm(path.join(config.audioDir, c.file), { force: true }); }));
  res.json({ ok: true });
});

admin.post('/packs/:id/clips', upload.array('files', 20), async (req, res) => {
  const p = pack(req.params.id); if (!p) return res.status(404).json({ error: 'Not found' });
  const added = [], errors = [];
  for (const f of req.files || []) {
    try {
      const type = sniffType(f.buffer); // trust content, not the client's mimetype/extension
      if (!type) throw new Error('Only real MP3 or WAV files are accepted');
      const { samples, duration } = await decodeToMono16k(f.buffer);
      if (duration > config.maxClipSeconds) throw new Error(`Clip longer than ${config.maxClipSeconds}s`);
      if (duration < 0.5) throw new Error('Clip too short');
      if (!analyse(samples)) throw new Error('Clip is silent or too quiet to be scored');
      const id = uid(), file = `${id}.${type}`;
      await fs.writeFile(path.join(config.audioDir, file), f.buffer, { mode: 0o600 });
      const clip = { id, title: clean(path.parse(f.originalname).name, 60, 'Clip'), file, mime: type === 'mp3' ? 'audio/mpeg' : 'audio/wav', duration: Math.round(duration * 10) / 10, size: f.size };
      p.clips.push(clip); added.push(clip.title);
    } catch (e) { errors.push(`${f.originalname}: ${e.message}`); }
  }
  p.updatedAt = Date.now(); db.save();
  res.status(added.length ? 201 : 400).json({ pack: view(p), added, errors });
});

admin.patch('/clips/:clipId', (req, res) => {
  for (const p of db.data.packs) { const c = p.clips.find((x) => x.id === req.params.clipId);
    if (c) { c.title = clean(req.body?.title, 60, c.title); db.save(); return res.json(view(p)); } }
  res.status(404).json({ error: 'Not found' });
});

admin.delete('/clips/:clipId', async (req, res) => {
  for (const p of db.data.packs) { const i = p.clips.findIndex((x) => x.id === req.params.clipId);
    if (i >= 0) {
      const [c] = p.clips.splice(i, 1); dropReference(c.id);
      if (!p.clips.length) p.published = false;
      db.save(); await fs.rm(path.join(config.audioDir, c.file), { force: true });
      return res.json(view(p));
    } }
  res.status(404).json({ error: 'Not found' });
});

api.use('/admin', admin);
api.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.message });
  console.error(err); res.status(500).json({ error: 'Server error' });
});
