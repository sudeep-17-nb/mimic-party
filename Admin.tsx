import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminPack } from './types';
import { API } from './lib';

const KEY = 'mm_admin_token';
export function Admin() {
  const [token, setToken] = useState(sessionStorage.getItem(KEY) || '');
  const out = () => { sessionStorage.removeItem(KEY); setToken(''); };
  return <main className="app admin">{token ? <Panel token={token} onLogout={out} /> : <Login onToken={(t) => { sessionStorage.setItem(KEY, t); setToken(t); }} />}</main>;
}

function Login({ onToken }: { onToken: (t: string) => void }) {
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      const r = await fetch(`${API}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
      const j = await r.json(); if (!r.ok) throw new Error(r.status === 429 ? 'Too many attempts. Try later.' : j.error); onToken(j.token);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="card pop">
      <h2>🔒 Admin Login</h2>
      <input className="text-input" placeholder="Username" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} />
      <input className="text-input" type="password" placeholder="Password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      <button className="btn big pink" disabled={busy} onClick={submit}>Sign in</button>
      {err && <p className="err">{err}</p>}
      <a href="#/" className="muted">← Back to game</a>
    </section>
  );
}

function Panel({ token, onLogout }: { token: string; onLogout: () => void }) {
  const [packs, setPacks] = useState<AdminPack[]>([]);
  const [name, setName] = useState(''); const [msg, setMsg] = useState('');
  const hdr = { Authorization: `Bearer ${token}` };
  const req = useCallback(async (path: string, init: RequestInit = {}) => {
    const r = await fetch(`${API}/api/admin${path}`, { ...init, headers: { ...hdr, ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) } });
    if (r.status === 403 || r.status === 401) { onLogout(); throw new Error('Session expired'); }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || (j.errors || []).join('\n') || 'Request failed'); return j;
  }, [token]); // eslint-disable-line
  const load = useCallback(() => req('/packs').then(setPacks).catch((e) => setMsg(e.message)), [req]);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<unknown>) => { setMsg(''); try { await fn(); await load(); } catch (e) { setMsg((e as Error).message); } };

  return (
    <div className="panel">
      <header className="topbar"><h2>🎛 Audio Packs</h2><button className="btn" onClick={onLogout}>Log out</button></header>
      <div className="card row">
        <input className="text-input" placeholder="New pack name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        <button className="btn pink" disabled={!name.trim()} onClick={() => run(async () => { await req('/packs', { method: 'POST', body: JSON.stringify({ name }) }); setName(''); })}>Create</button>
      </div>
      {msg && <pre className="err" onClick={() => setMsg('')}>{msg}</pre>}
      {!packs.length && <p className="muted">No packs yet. Create one, upload MP3/WAV clips (max 20s, 10MB), preview, then publish.</p>}
      {packs.map((p) => <PackCard key={p.id} pack={p} token={token} run={run} req={req} />)}
    </div>
  );
}

function PackCard({ pack, token, run, req }: { pack: AdminPack; token: string; run: (f: () => Promise<unknown>) => Promise<void>; req: (p: string, i?: RequestInit) => Promise<any> }) { // eslint-disable-line
  const file = useRef<HTMLInputElement>(null); const [up, setUp] = useState(false);
  const patch = (b: object) => run(() => req(`/packs/${pack.id}`, { method: 'PATCH', body: JSON.stringify(b) }));
  const upload = (files: FileList | null) => {
    if (!files?.length) return; const fd = new FormData(); [...files].forEach((f) => fd.append('files', f));
    setUp(true); run(() => req(`/packs/${pack.id}/clips`, { method: 'POST', body: fd })).finally(() => { setUp(false); if (file.current) file.current.value = ''; });
  };
  return (
    <div className="card pack">
      <div className="row between">
        <div><b>{pack.name}</b> <span className={`badge ${pack.published ? 'live' : ''}`}>{pack.published ? 'PUBLISHED' : 'DRAFT'}</span><div className="muted">{pack.clips.length} clips</div></div>
        <div className="row">
          <button className="btn" onClick={() => { const n = prompt('Rename pack', pack.name); if (n) patch({ name: n }); }}>✏️</button>
          <button className={`btn ${pack.published ? 'purple' : 'pink'}`} onClick={() => patch({ published: !pack.published })}>{pack.published ? 'Unpublish' : 'Publish'}</button>
          <button className="btn danger" onClick={() => confirm(`Delete "${pack.name}" and all its clips?`) && run(() => req(`/packs/${pack.id}`, { method: 'DELETE' }))}>🗑</button>
        </div>
      </div>
      <ul className="clips">
        {pack.clips.map((c) => (
          <li key={c.id}>
            <span className="nm">{c.title}<small> {c.duration}s · {c.mime.split('/')[1]}</small></span>
            <audio controls preload="none" src={`${API}/api/audio/${c.id}?t=${encodeURIComponent(token)}`} />
            <button className="btn" onClick={() => { const n = prompt('Clip title', c.title); if (n) run(() => req(`/clips/${c.id}`, { method: 'PATCH', body: JSON.stringify({ title: n }) })); }}>✏️</button>
            <button className="btn danger" onClick={() => confirm('Delete this clip?') && run(() => req(`/clips/${c.id}`, { method: 'DELETE' }))}>🗑</button>
          </li>
        ))}
      </ul>
      <input ref={file} type="file" multiple accept=".mp3,.wav,audio/mpeg,audio/wav" hidden onChange={(e) => upload(e.target.files)} />
      <button className="btn yellow" disabled={up} onClick={() => file.current?.click()}>{up ? 'Uploading…' : '⬆ Upload MP3 / WAV'}</button>
    </div>
  );
}
