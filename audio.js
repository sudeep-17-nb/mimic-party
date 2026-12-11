// Decoding + voice-similarity scoring. Runs ONLY on the server so scores can't be forged by clients.
import decode from 'audio-decode';

const SR = 16000, FRAME = 512, HOP = 256, MINLAG = 32, MAXLAG = 228, N = 64;

export function sniffType(buf) {
  if (buf.length < 12) return null;
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

export async function decodeToMono16k(buf) {
  const ab = await decode(new Uint8Array(buf).buffer); // exact copy: pooled Buffers have offsets
  const ch = ab.numberOfChannels, len = ab.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c); for (let i = 0; i < len; i++) mono[i] += d[i] / ch; }
  const ratio = ab.sampleRate / SR, outLen = Math.floor(len / ratio), out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const p = i * ratio, i0 = Math.floor(p), f = p - i0;
    out[i] = mono[i0] * (1 - f) + (mono[Math.min(i0 + 1, len - 1)] * f);
  }
  return { samples: out, duration: len / ab.sampleRate };
}

function pitchOf(x, s) {
  let e0 = 0;
  for (let i = 0; i < FRAME; i++) e0 += x[s + i] * x[s + i];
  if (e0 < 1e-6) return 0;
  const r = new Float32Array(MAXLAG + 1);
  let best = 0, bestLag = 0;
  for (let lag = MINLAG; lag <= MAXLAG; lag++) {
    let a = 0, e1 = 0;
    for (let i = 0; i < FRAME; i++) { const y = x[s + i + lag]; a += x[s + i] * y; e1 += y * y; }
    r[lag] = a / Math.sqrt(e0 * e1 + 1e-9);
    if (r[lag] > best) { best = r[lag]; bestLag = lag; }
  }
  if (best < 0.5) return 0;
  const half = Math.round(bestLag / 2);
  if (half >= MINLAG && r[half] >= 0.88 * best) bestLag = half; // octave-error guard
  return SR / bestLag;
}

/** Feature track: energy + relative pitch (semitones vs own median) + voiced flag, N points. */
export function analyse(x) {
  const nF = Math.floor((x.length - FRAME - MAXLAG) / HOP) + 1;
  if (nF < 8) return null;
  const rms = new Float32Array(nF);
  let max = 0;
  for (let f = 0; f < nF; f++) {
    let e = 0; const s = f * HOP;
    for (let i = 0; i < FRAME; i++) e += x[s + i] * x[s + i];
    rms[f] = Math.sqrt(e / FRAME); if (rms[f] > max) max = rms[f];
  }
  if (max < 0.004) return null; // silence
  const thr = max * 0.12;
  let first = 0, last = nF - 1;
  while (first < last && rms[first] < thr) first++;
  while (last > first && rms[last] < thr) last--;
  const len = last - first + 1; if (len < 6) return null;
  const f0 = new Float32Array(len);
  for (let k = 0; k < len; k++) if (rms[first + k] >= thr) f0[k] = pitchOf(x, (first + k) * HOP);
  const voiced = [...f0].filter((v) => v > 0).sort((a, b) => a - b);
  const med = voiced.length ? voiced[voiced.length >> 1] : 0;
  const e = new Float32Array(N), p = new Float32Array(N), v = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const k = Math.min(len - 1, Math.floor(((i + 0.5) * len) / N));
    e[i] = rms[first + k] / max;
    if (f0[k] > 0 && med > 0 && voiced.length >= 3) { v[i] = 1; p[i] = Math.max(-12, Math.min(12, 12 * Math.log2(f0[k] / med))); }
  }
  return { e, p, v };
}

function dtw(a, b) {
  const band = 12, INF = 1e9;
  const D = Array.from({ length: N + 1 }, () => new Float32Array(N + 1).fill(INF));
  const L = Array.from({ length: N + 1 }, () => new Uint16Array(N + 1));
  D[0][0] = 0;
  for (let i = 1; i <= N; i++) for (let j = Math.max(1, i - band); j <= Math.min(N, i + band); j++) {
    let c = 0.45 * Math.abs(a.e[i - 1] - b.e[j - 1]);
    const va = a.v[i - 1], vb = b.v[j - 1];
    if (va && vb) c += 0.45 * Math.min(1, Math.abs(a.p[i - 1] - b.p[j - 1]) / 6);
    else if (va !== vb) c += 0.45;
    let m = D[i - 1][j - 1], l = L[i - 1][j - 1];
    if (D[i - 1][j] < m) { m = D[i - 1][j]; l = L[i - 1][j]; }
    if (D[i][j - 1] < m) { m = D[i][j - 1]; l = L[i][j - 1]; }
    D[i][j] = m + c; L[i][j] = l + 1;
  }
  return D[N][N] / Math.max(1, L[N][N]);
}

export function similarity(ref, rec) {
  if (!ref || !rec) return 0;
  return Math.max(0, Math.min(100, Math.round(100 * Math.exp(-4 * dtw(ref, rec)))));
}

const refCache = new Map(); // clipId -> features
export async function getReference(clip, filePath, fsp) {
  if (refCache.has(clip.id)) return refCache.get(clip.id);
  const { samples } = await decodeToMono16k(await fsp.readFile(filePath));
  const f = analyse(samples); refCache.set(clip.id, f); return f;
}
export const dropReference = (id) => refCache.delete(id);

export async function scoreRecording(wavBuf, ref) {
  try {
    const { samples } = await decodeToMono16k(wavBuf);
    return similarity(ref, analyse(samples));
  } catch (e) { console.error("score error", e); return 0; }
}
