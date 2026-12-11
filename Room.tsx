import { useEffect, useMemo, useRef, useState } from 'react';
import type { PackInfo, RoomState } from './types';
import { API, myId, Profile, Recorder, Recording, audioUrl, buzz, call, enableMic, micReady, playUrl, startRecording } from './lib';

function useServerClock(room: RoomState) {
  const offset = useRef(0); offset.current = room.now - Date.now();
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 200); return () => clearInterval(i); }, []);
  return room.endsAt ? Math.max(0, Math.ceil((room.endsAt - (Date.now() + offset.current)) / 1000)) : 0;
}

export function Room({ room, onLeave }: { room: RoomState; profile?: Profile; onLeave: () => void }) {
  const me = room.players.find((p) => p.id === myId()) ?? null; // display only; authority is server-side
  return (
    <main className="app">
      <div className="bg-blobs" aria-hidden />
      <header className="topbar">
        <button className="back" onClick={onLeave}>✕ Leave</button>
        <span className="chip">Room <b>{room.code}</b></span>
        {room.phase !== 'lobby' && <span className="chip">Round {room.round}/{room.totalRounds}</span>}
      </header>
      {room.phase === 'lobby' && <Lobby room={room} me={me} />}
      {(room.phase === 'listen' || room.phase === 'record' || room.phase === 'scoring') && <Play room={room} />}
      {room.phase === 'results' && <Results room={room} />}
      {room.phase === 'over' && <Over room={room} />}
    </main>
  );
}

function PlayerGrid({ room }: { room: RoomState }) {
  return (
    <div className="players">
      {room.players.map((p) => (
        <div key={p.id} className={`pl ${p.ready ? 'ready' : ''} ${p.connected ? '' : 'off'}`}>
          <div className="av">{p.avatar}{p.id === room.hostId && <i title="Host">👑</i>}</div>
          <span className="nm">{p.name}</span>
          <span className="st">{!p.connected ? 'reconnecting…' : p.ready ? '✔ Ready' : 'Not ready'}</span>
        </div>
      ))}
    </div>
  );
}

function Lobby({ room, me }: { room: RoomState; me: RoomState['players'][number] | null }) {
  const [packs, setPacks] = useState<PackInfo[] | null>(null);
  const [mic, setMic] = useState(micReady());
  const [msg, setMsg] = useState('');
  const myId = useMemo(() => me?.id, [me]);
  const isHost = myId === room.hostId;
  useEffect(() => { fetch(`${API}/api/packs`).then((r) => r.json()).then(setPacks).catch(() => setPacks([])); }, []);
  const run = async (ev: string, p?: unknown) => { setMsg(''); try { const r = await call(ev, p); if (!r.ok) setMsg(r.error || 'Not allowed'); else buzz(); } catch (e) { setMsg((e as Error).message); } };
  const askMic = async () => { try { await enableMic(); setMic(true); setMsg(''); } catch (e) { setMsg((e as Error).message); } };
  const share = () => { const t = `Join my Mimic Mania room: ${room.code}  ${location.origin}`; if (navigator.share) navigator.share({ text: t }).catch(() => {}); else navigator.clipboard?.writeText(t).then(() => setMsg('Invite copied!')); };

  return (
    <section className="lobby pop">
      <button className="code-big" onClick={share} title="Tap to share">{room.code}<small>tap to invite 📤</small></button>
      <p className="muted">{room.players.length}/8 players · need at least 2</p>
      <PlayerGrid room={room} />
      {isHost && (
        <div className="card">
          <label>Audio pack
            <select value={room.packId ?? ''} onChange={(e) => run('host:settings', { packId: e.target.value })}>
              <option value="">{packs === null ? 'Loading…' : packs.length ? 'Choose a pack…' : 'No packs published yet'}</option>
              {packs?.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.clipCount} clips)</option>)}
            </select>
          </label>
          <label>Rounds: <b>{room.rounds}</b>
            <input type="range" min={1} max={7} value={room.rounds} onChange={(e) => run('host:settings', { rounds: +e.target.value })} />
          </label>
        </div>
      )}
      {!isHost && <p className="muted">Pack: <b>{room.packName ?? 'host is choosing…'}</b> · {room.rounds} rounds</p>}
      {!mic && <button className="btn yellow" onClick={askMic}>🎙 Enable microphone</button>}
      <div className="row">
        {!isHost && <button className={`btn big ${me?.ready ? 'purple' : 'pink'}`} onClick={() => run('player:ready', !me?.ready)}>{me?.ready ? 'Not ready' : "I'm ready!"}</button>}
        {isHost && <button className="btn big pink" onClick={() => run('host:start')}>Start Game ▶</button>}
      </div>
      {msg && <div className="toast" onClick={() => setMsg('')}>{msg}</div>}
    </section>
  );
}

let lastRecording: Recording | null = null; // kept for "play my voice" on the results screen

function Play({ room }: { room: RoomState }) {
  const secs = useServerClock(room);
  const clipId = room.clip?.id;
  const rec = useRef<Recorder | null>(null);
  const sent = useRef(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [level, setLevel] = useState(0);
  const [err, setErr] = useState('');
  const key = `${room.round}`;

  useEffect(() => { sent.current = false; lastRecording = null; }, [key]);

  // Listen phase: play the original
  useEffect(() => {
    if (room.phase !== 'listen' || !clipId) return;
    audio.current?.pause(); audio.current = playUrl(audioUrl(clipId));
    return () => { audio.current?.pause(); };
  }, [room.phase, clipId]);

  const finish = async () => {
    if (sent.current || !rec.current) return; sent.current = true;
    const r = rec.current; rec.current = null;
    try { const out = await r.stop(); lastRecording = out; await call('round:submit', out.wav); }
    catch { await call('round:submit', new ArrayBuffer(0)).catch(() => {}); }
  };

  // Record phase
  useEffect(() => {
    if (room.phase !== 'record') return;
    (async () => {
      try { await enableMic(); rec.current = startRecording(); buzz(80); }
      catch (e) { setErr((e as Error).message); sent.current = true; call('round:submit', new ArrayBuffer(0)).catch(() => {}); }
    })();
    const raf = setInterval(() => rec.current && setLevel(rec.current.level()), 80);
    return () => { clearInterval(raf); finish(); };
  }, [room.phase, key]); // eslint-disable-line

  useEffect(() => { if (room.phase === 'record' && secs === 0) finish(); }, [secs, room.phase]); // eslint-disable-line

  const me = room.players.filter((p) => p.submitted).length;
  return (
    <section className="play pop">
      <div className={`timer ${room.phase === 'record' && secs <= 3 ? 'hot' : ''}`}>{room.phase === 'scoring' ? '…' : secs}</div>
      {room.phase === 'listen' && <><h2>👂 Listen closely!</h2><div className="wave on" /><button className="btn" onClick={() => clipId && (audio.current?.pause(), audio.current = playUrl(audioUrl(clipId)))}>↻ Replay</button></>}
      {room.phase === 'record' && <>
        <h2>🎤 Your turn — mimic it!</h2>
        <div className="meter"><i style={{ width: `${Math.round(level * 100)}%` }} /></div>
        <p className="muted">{me}/{room.players.length} done</p>
        <button className="btn big pink" onClick={finish}>■ Done</button>
        {err && <p className="err">{err}</p>}
      </>}
      {room.phase === 'scoring' && <><h2>🧮 Scoring voices…</h2><div className="wave on" /></>}
    </section>
  );
}

function Results({ room }: { room: RoomState }) {
  const secs = useServerClock(room);
  const r = room.results; const el = useRef<HTMLAudioElement | null>(null);
  if (!r) return null;
  const play = (u: string) => { el.current?.pause(); el.current = playUrl(u); };
  return (
    <section className="results pop">
      <h2>Round {room.round} results</h2>
      <p className="muted">Clip: <b>{r.title}</b></p>
      <ol className="board">
        {r.rows.map((x, i) => (
          <li key={x.id} style={{ animationDelay: `${i * 90}ms` }}>
            <span className="rank">{i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}</span>
            <span className="av">{x.avatar}</span><span className="nm">{x.name}</span>
            <span className="sim">{x.submitted ? `${x.similarity}%` : 'no voice'}{x.bonus ? ` +${x.bonus}` : ''}</span>
            <b className="pts">+{x.points}</b>
          </li>
        ))}
      </ol>
      <div className="row">
        {room.clip && <button className="btn" onClick={() => play(audioUrl(room.clip!.id))}>▶ Original</button>}
        {lastRecording && <button className="btn" onClick={() => play(lastRecording!.url)}>▶ My voice</button>}
      </div>
      <p className="muted">{room.round >= room.totalRounds ? 'Final results in' : 'Next round in'} {secs}s</p>
      <p className="muted">Total: {[...room.players].sort((a, b) => b.score - a.score).map((p) => `${p.avatar}${p.score}`).join('  ')}</p>
    </section>
  );
}

function Over({ room, }: { room: RoomState }) {
  const [msg, setMsg] = useState('');
  const f = room.final ?? [];
  return (
    <section className="over pop">
      <h2>🏆 Final Leaderboard</h2>
      <div className="podium">{f.slice(0, 3).map((p, i) => <div key={p.id} className={`p p${i}`}><span className="av">{p.avatar}</span><b>{p.name}</b><em>{p.score}</em></div>)}</div>
      <ol className="board">{f.map((p, i) => <li key={p.id}><span className="rank">{i + 1}</span><span className="av">{p.avatar}</span><span className="nm">{p.name}</span><b className="pts">{p.score}</b></li>)}</ol>
      <button className="btn big pink" onClick={async () => { const r = await call('host:again'); if (!r.ok) setMsg('Only the host can restart — wait for them!'); }}>↻ Play again (host)</button>
      {msg && <div className="toast" onClick={() => setMsg('')}>{msg}</div>}
    </section>
  );
}
