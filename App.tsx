import { useCallback, useEffect, useState } from 'react';
import type { RoomState } from './types';
import { AVATARS, Profile, Settings, call, connect, loadProfile, loadSettings, saveProfile, saveSettings, buzz } from './lib';
import { Room } from './Room';
import { Admin } from './Admin';

type Screen = 'menu' | 'create' | 'join' | 'how' | 'settings' | 'profile';

export function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => { const f = () => setHash(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  if (hash.startsWith('#/admin')) return <Admin />;
  return <Player />;
}

function Player() {
  const [screen, setScreen] = useState<Screen>('menu');
  const [profile, setProfile] = useState<Profile>(loadProfile);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [isPublic, setIsPublic] = useState(false);

  const onState = useCallback((s: RoomState | null) => setRoom(s), []);
  // Reconnect to a room automatically after a refresh / network drop.
  useEffect(() => { if (sessionStorage.getItem('mm_token') && profile.name) connect(profile.name, onState).catch(() => {}); }, []); // eslint-disable-line

  const needName = () => { if (profile.name.trim()) return true; setScreen('profile'); setErr('Pick a name first!'); return false; };
  const act = async (event: string, payload: object) => {
    if (!needName()) return; setBusy(true); setErr('');
    try {
      await connect(profile.name, onState);
      const r = await call(event, { ...payload, name: profile.name, avatar: profile.avatar });
      if (!r.ok) setErr(r.error || 'Something went wrong'); else buzz();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const leave = async () => { try { await call('room:leave'); } catch { /* ignore */ } setRoom(null); setScreen('menu'); };

  if (room) return <Room room={room} profile={profile} onLeave={leave} />;

  return (
    <main className="app">
      <div className="bg-blobs" aria-hidden />
      {screen === 'menu' && (
        <section className="menu pop">
          <h1 className="logo"><span>MIMIC</span><b>MANIA</b></h1>
          <p className="tag">Hear it. Copy it. Win it. 🎤</p>
          <button className="btn big pink" disabled={busy} onClick={() => act('room:quick', {})}>▶ Play</button>
          <button className="btn big yellow" onClick={() => { setErr(''); setScreen('create'); }}>＋ Create Room</button>
          <button className="btn big purple" onClick={() => { setErr(''); setScreen('join'); }}>🔑 Join Room</button>
          <div className="row">
            <button className="btn" onClick={() => setScreen('how')}>❓ How to Play</button>
            <button className="btn" onClick={() => setScreen('settings')}>⚙️ Settings</button>
          </div>
          <button className="profile-chip" onClick={() => setScreen('profile')}><span>{profile.avatar}</span>{profile.name || 'Set your profile'}</button>
        </section>
      )}
      {screen === 'create' && (
        <Card title="Create Room" back={() => setScreen('menu')}>
          <p>You'll get a 5-letter code to share with friends (2–8 players).</p>
          <label className="check"><input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} /> Open to quick-match players</label>
          <button className="btn big pink" disabled={busy} onClick={() => act('room:create', { isPublic })}>Create</button>
        </Card>
      )}
      {screen === 'join' && (
        <Card title="Join Room" back={() => setScreen('menu')}>
          <input className="code-input" value={code} maxLength={5} autoCapitalize="characters" placeholder="CODE" onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <button className="btn big yellow" disabled={busy || code.length < 5} onClick={() => act('room:join', { code })}>Join</button>
        </Card>
      )}
      {screen === 'how' && <Card title="How to Play" back={() => setScreen('menu')}><HowTo /></Card>}
      {screen === 'settings' && <SettingsCard back={() => setScreen('menu')} />}
      {screen === 'profile' && (
        <Card title="Player Profile" back={() => { if (profile.name.trim()) { saveProfile(profile); setErr(''); setScreen('menu'); } else setErr('Please enter a name'); }}>
          <input className="text-input" value={profile.name} maxLength={16} placeholder="Your name" onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
          <div className="avatars">{AVATARS.map((a) => <button key={a} className={a === profile.avatar ? 'sel' : ''} onClick={() => setProfile({ ...profile, avatar: a })}>{a}</button>)}</div>
          <button className="btn big pink" onClick={() => { if (!profile.name.trim()) return setErr('Please enter a name'); saveProfile(profile); setErr(''); setScreen('menu'); }}>Save</button>
        </Card>
      )}
      {err && <div className="toast" onClick={() => setErr('')}>{err}</div>}
    </main>
  );
}

function Card({ title, back, children }: { title: string; back: () => void; children: React.ReactNode }) {
  return <section className="card pop"><button className="back" onClick={back}>← Back</button><h2>{title}</h2>{children}</section>;
}

function HowTo() {
  return (
    <ol className="how">
      <li><b>Gather</b> 2–8 friends with a room code.</li>
      <li><b>Listen</b> — a short sound or voice clip plays for everyone.</li>
      <li><b>Mimic</b> — the mic opens. Copy the clip's rhythm, loudness and pitch before the timer ends!</li>
      <li><b>Score</b> — the server compares your voice to the original: up to <b>100 pts</b>, plus <b>+10</b> for the best mimic of the round.</li>
      <li><b>Win</b> — most points after the last round takes the crown 👑</li>
      <li>Tip: play in a quiet spot, hold the phone near your mouth, and allow microphone access.</li>
    </ol>
  );
}

function SettingsCard({ back }: { back: () => void }) {
  const [s, setS] = useState<Settings>(loadSettings);
  const up = (n: Partial<Settings>) => { const v = { ...s, ...n }; setS(v); saveSettings(v); };
  return (
    <Card title="Settings" back={back}>
      <label className="slider">Volume <input type="range" min={0} max={1} step={0.05} value={s.volume} onChange={(e) => up({ volume: +e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={s.vibrate} onChange={(e) => up({ vibrate: e.target.checked })} /> Vibration feedback</label>
    </Card>
  );
}
