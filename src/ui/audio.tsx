/* Musique : « Lobby » dans les menus, « Neutral » en partie. Volume et coupure gardés entre les lancements. */
import { useEffect, useRef, useState } from 'react';
import lobbyUrl from '../assets/music/lobby.mp3';
import neutralUrl from '../assets/music/neutral.mp3';

export type Track = 'lobby' | 'neutral';
const URLS: Record<Track, string> = { lobby: lobbyUrl, neutral: neutralUrl };
const KEY = 'gwb-game.sound';

interface Settings { volume: number; muted: boolean }
function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Settings | null;
    if (raw && typeof raw.volume === 'number') return { volume: Math.min(1, Math.max(0, raw.volume)), muted: !!raw.muted };
  } catch { /* rien */ }
  return { volume: 0.5, muted: false };
}

let settings = load();
let current: Track | null = null;
const listeners = new Set<() => void>();
const audio = typeof Audio !== 'undefined' ? new Audio() : null;
if (audio) { audio.loop = true; audio.preload = 'auto'; }

function apply() {
  if (!audio) return;
  audio.volume = settings.volume;
  audio.muted = settings.muted;
}
apply();

/** Lance une piste (en boucle). Si le navigateur bloque la lecture, elle démarre au premier clic. */
export function playTrack(track: Track) {
  if (!audio || current === track) return;
  current = track;
  audio.src = URLS[track];
  audio.currentTime = 0;
  audio.play().catch(() => {
    const retry = () => { audio.play().catch(() => undefined); window.removeEventListener('pointerdown', retry); };
    window.addEventListener('pointerdown', retry);
  });
}

export function setSound(next: Partial<Settings>) {
  settings = { ...settings, ...next };
  apply();
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* rien */ }
  listeners.forEach(f => f());
}

function useSound(): Settings {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force(n => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return settings;
}

/** Réglages du son : volume de la musique et coupure. */
export function SoundSettings() {
  const s = useSound();
  return (
    <div className="sound-settings">
      <label className="sound-row">
        <span>Musique</span>
        <input type="range" min={0} max={100} value={Math.round(s.volume * 100)} onChange={e => setSound({ volume: Number(e.target.value) / 100, muted: false })} aria-label="Volume de la musique" />
        <b>{s.muted ? 'coupée' : `${Math.round(s.volume * 100)} %`}</b>
      </label>
      <button className="btn" onClick={() => setSound({ muted: !s.muted })}>{s.muted ? '🔈 Remettre le son' : '🔇 Couper le son'}</button>
    </div>
  );
}

/** Onglet en haut à droite : réglages du son, et « Quitter » si une action est donnée. */
export function SettingsTab({ onQuit, quitLabel = 'Quitter la partie' }: { onQuit?: () => void; quitLabel?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Un clic en dehors du menu le ferme.
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className="settings-tab" ref={ref} onClick={e => e.stopPropagation()}>
      <button className="settings-btn" onClick={() => setOpen(o => !o)} aria-expanded={open} title="Réglages">⚙ Menu</button>
      {open && (
        <div className="settings-panel">
          <h4>Son</h4>
          <SoundSettings />
          {onQuit && <button className="btn btn-danger settings-quit" onClick={() => { setOpen(false); onQuit(); }}>{quitLabel}</button>}
        </div>
      )}
    </div>
  );
}
