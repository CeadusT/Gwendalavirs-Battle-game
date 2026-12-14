/* Tapis de jeu : une illustration choisie dans le menu, affichée sous la ligne du milieu (ta moitié du plateau). */
import { useState } from 'react';
import m1 from '../assets/mats/mat1.webp';
import m2 from '../assets/mats/mat2.webp';
import m3 from '../assets/mats/mat3.webp';
import m4 from '../assets/mats/mat4.webp';
import m5 from '../assets/mats/mat5.webp';
import m6 from '../assets/mats/mat6.webp';
import m7 from '../assets/mats/mat7.webp';

export const PLAYMATS: { id: string; name: string; url: string }[] = [
  { id: 'pont', name: 'Sur le pont', url: m1 },
  { id: 'dessin', name: 'Le Dessin', url: m2 },
  { id: 'tempete', name: 'Tempête de couleurs', url: m3 },
  { id: 'chevauchee', name: 'La chevauchée', url: m4 },
  { id: 'crepuscule', name: 'Crépuscule', url: m5 },
  { id: 'escalade', name: 'L’escalade', url: m6 },
  { id: 'jardins', name: 'Les jardins', url: m7 },
];
const KEY = 'gwb-game.playmat';

export function getPlaymat(): string | null {
  try { return localStorage.getItem(KEY) || null; } catch { return null; }
}
export const playmatUrl = (id: string | null) => PLAYMATS.find(p => p.id === id)?.url ?? null;

/** Fenêtre de choix du tapis de jeu. */
export function PlaymatPicker({ onClose }: { onClose: () => void }) {
  const [chosen, setChosen] = useState<string | null>(getPlaymat);
  const pick = (id: string | null) => {
    setChosen(id);
    try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); } catch { /* rien */ }
  };
  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog mats" onClick={e => e.stopPropagation()}>
        <h2>Tapis de jeu</h2>
        <p className="dialog-hint">L’illustration s’affiche sur ta moitié du plateau, sous la ligne du milieu.</p>
        <div className="mats-grid">
          <button className={`mat-choice mat-none${chosen ? '' : ' is-on'}`} onClick={() => pick(null)}><span>Parchemin (par défaut)</span></button>
          {PLAYMATS.map(p => (
            <button key={p.id} className={`mat-choice${chosen === p.id ? ' is-on' : ''}`} onClick={() => pick(p.id)} style={{ backgroundImage: `url("${p.url}")` }}>
              <span>{p.name}</span>
            </button>
          ))}
        </div>
        <div className="dialog-buttons"><button className="btn btn-primary" onClick={onClose}>Fermer</button></div>
      </div>
    </div>
  );
}
