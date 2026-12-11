import { io, Socket } from 'socket.io-client';
import type { RoomState } from './types';

export const API = (import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, '') || '';

// ---------- profile & settings ----------
export interface Profile { name: string; avatar: string }
export interface Settings { volume: number; vibrate: boolean }
export const AVATARS = ['🦊', '🐸', '🐼', '🦄', '🐙', '🐵', '🦁', '🐯', '🐧', '🐲', '👾', '🤖'];
const read = <T,>(k: string, d: T): T => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) || '{}') }; } catch { return d; } };
export const loadProfile = () => read<Profile>('mm_profile', { name: '', avatar: AVATARS[0] });
export const saveProfile = (p: Profile) => localStorage.setItem('mm_profile', JSON.stringify(p));
export const loadSettings = () => read<Settings>('mm_settings', { volume: 1, vibrate: true });
export const saveSettings = (s: Settings) => localStorage.setItem('mm_settings', JSON.stringify(s));
export const buzz = (ms = 30) => { if (loadSettings().vibrate && navigator.vibrate) navigator.vibrate(ms); };

// ---------- network ----------
let socket: Socket | null = null;
let token = sessionStorage.getItem('mm_token') || '';
export const myId = () => sessionStorage.getItem('mm_id') || '';
export const playerToken = () => token;

async function newToken(name: string) {
  const r = await fetch(`${API}/api/guest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!r.ok) throw new Error('Cannot reach server');
  const j = await r.json(); token = j.token; sessionStorage.setItem('mm_token', token); sessionStorage.setItem('mm_id', j.id);
}

export async function connect(name: string, onState: (s: RoomState | null) => void): Promise<Socket> {
  if (socket) { socket.off('room:state'); socket.on('room:state', (s: RoomState) => onState(s)); if (socket.connected) return socket; }
  if (!token) await newToken(name);
  return new Promise((resolve, reject) => {
    socket = io(API || undefined, { auth: (cb) => cb({ token }), transports: ['websocket', 'polling'] });
    socket.on('room:state', (s: RoomState) => onState(s));
    socket.on('connect', () => resolve(socket!));
    socket.on('connect_error', async (e) => {
      if (e.message === 'unauthorized') { try { await newToken(name); socket!.connect(); } catch (x) { reject(x); } }
    });
    setTimeout(() => reject(new Error('Server connection timed out')), 10000);
  });
}
export function call<T = { ok: boolean; error?: string; code?: string }>(event: string, payload?: unknown): Promise<T> {
  return new Promise((res, rej) => {
    if (!socket) return rej(new Error('Not connected'));
    const t = setTimeout(() => rej(new Error('Server did not answer')), 8000);
    socket.emit(event, payload, (r: T) => { clearTimeout(t); res(r); });
  });
}
export const audioUrl = (clipId: string, t = token) => `${API}/api/audio/${clipId}?t=${encodeURIComponent(t)}`;

// ---------- microphone ----------
let micStream: MediaStream | null = null;
export async function enableMic(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')
    throw new Error('This browser cannot record audio. Use Chrome on Android (HTTPS required).');
  if (micStream?.active) return;
  micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
}
export const micReady = () => !!micStream?.active;

export interface Recording { wav: ArrayBuffer; url: string }
export interface Recorder { stop: () => Promise<Recording>; level: () => number }

export function startRecording(): Recorder {
  if (!micStream) throw new Error('Microphone not enabled');
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
  const mr = new MediaRecorder(micStream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 512;
  ctx.createMediaStreamSource(micStream).connect(an); const buf = new Uint8Array(an.fftSize);
  mr.start(100);
  return {
    level: () => { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); return Math.min(1, m / 90); },
    stop: () => new Promise((resolve, reject) => {
      mr.onstop = async () => {
        ctx.close();
        try {
          const blob = new Blob(chunks, { type: mr.mimeType });
          resolve({ wav: await toWav16k(await blob.arrayBuffer()), url: URL.createObjectURL(blob) });
        } catch (e) { reject(e); }
      };
      if (mr.state !== 'inactive') mr.stop(); else mr.onstop?.(new Event('stop'));
    }),
  };
}

async function toWav16k(data: ArrayBuffer): Promise<ArrayBuffer> {
  const ctx = new AudioContext(); const ab = await ctx.decodeAudioData(data); ctx.close();
  const SR = 16000, len = Math.max(1, Math.floor(ab.duration * SR));
  const off = new OfflineAudioContext(1, len, SR); const src = off.createBufferSource(); src.buffer = ab; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + len * 2)); const w = (o: number, s: string) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); out.setUint32(4, 36 + len * 2, true); w(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, SR, true); out.setUint32(28, SR * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, len * 2, true);
  for (let i = 0; i < len; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return out.buffer;
}

export function playUrl(url: string): HTMLAudioElement { const a = new Audio(url); a.volume = loadSettings().volume; a.play().catch(() => {}); return a; }
