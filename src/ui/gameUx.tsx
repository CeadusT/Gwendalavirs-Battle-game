/* Aides d'interface : mots-clés expliqués, paliers de Spire d'une carte, pastilles d'effets,
   journal détaillé, raisons courtes d'une cible refusée et texte « Copier pour Claude ». */
import { useMemo, useState } from 'react';
import type { CardDef, GameState, LogEntry, PlayerIndex } from '../engine/types';
import { attackOf, defOf, healthOf } from '../engine/game';
import { plainText } from '../engine/keywords';

/** Définitions affichées à côté de la carte agrandie. */
export const KEYWORD_INFO: [RegExp, string, string][] = [
  [/\bR[ée]action\b|\bRapide\b/i, 'Réaction', 'Se joue aussi pendant le tour adverse, en réponse à une attaque ou un effet.'],
  [/\bFinesse\b/i, 'Finesse X', 'Au choix : créer X jetons Dague, ou sacrifier X Dagues, ou ne rien faire.'],
  [/\bDague\s*\(/i, 'Dague', 'Sacrifiée par un effet : inflige 2 blessures (Héros ou personnage épuisé). Renvoyée en main : sacrifiée à la place.'],
  [/\bFurtif\b/i, 'Furtif', 'Lorsqu’il attaque, l’adversaire ne peut pas utiliser de Réaction en réponse.'],
  [/\bInciblable\b/i, 'Inciblable', 'Ne peut être ni ciblé par des Dessins, ni attaqué.'],
  [/\bInterception\b/i, 'Interception', 'Quand ton Héros est attaqué, ce personnage peut s’engager pour prendre l’attaque à sa place.'],
  [/\bFonceur\b/i, 'Fonceur', 'Peut attaquer et utiliser son effet dès son arrivée en jeu.'],
  [/\bVigueur\b/i, 'Vigueur', 'Se redresse à la fin de ton tour.'],
  [/\bRobuste\b/i, 'Robuste', 'Chaque instance de blessures qu’il subit est réduite de 1.'],
  [/\bPortée\b/i, 'Portée', 'La cible attaquée ne peut pas répliquer.'],
  [/\bHiatus\b/i, 'Hiatus', 'Ne peut pas être ciblé par des Dessins.'],
  [/Immunité au combat/i, 'Immunité au combat', 'Ne subit aucune blessure en combat.'],
  [/[ée]ternel/i, 'Éternel', 'Le Dessin reste en jeu au lieu d’aller à la défausse.'],
  [/arrive (engagée?|épuisée?)/i, 'Arrive engagé', 'Entre en jeu déjà engagé.'],
  [/\bUnique\b/, 'Unique', 'Un seul exemplaire à la fois sur ton terrain.'],
  [/➔/, 'Spire', 'Un effet « ➔ Spire » ne marche que si ta Spire correspond au moment où la carte est jouée (Basses : 0-2, Hautes : 3-5, paire, impaire, ou un numéro).'],
];

export function keywordsOf(def: CardDef): { name: string; text: string }[] {
  const t = `${plainText(def.text)} ${def.subtype}`;
  return KEYWORD_INFO.filter(([re]) => re.test(t)).map(([, name, text]) => ({ name, text }));
}

/** Cases de la jauge de Spire où un effet de la carte s'active. */
export function spireTiersOf(def: CardDef): Set<number> {
  const t = plainText(def.text);
  const on = new Set<number>();
  for (const m of t.matchAll(/Spires?\s+(\d)/gi)) on.add(Number(m[1]));
  const add = (f: (n: number) => boolean) => { for (let n = 0; n <= 6; n++) if (f(n)) on.add(n); };
  if (/Spires?\s+paires?/i.test(t)) add(n => n % 2 === 0);
  if (/Spires?\s+impaires?/i.test(t)) add(n => n % 2 === 1);
  if (/Basses?\s+Spires?/i.test(t)) add(n => n <= 2);
  if (/Hautes?\s+Spires?/i.test(t)) add(n => n >= 3 && n <= 5);
  return on;
}

/** Pastilles d'état affichées sur une carte en jeu. */
export function chipsFor(state: GameState, uid: string): { label: string; tone: 'up' | 'down' | 'info'; title: string }[] {
  const card = state.cards[uid];
  if (!card) return [];
  const def = defOf(state, uid);
  const chips: { label: string; tone: 'up' | 'down' | 'info'; title: string }[] = [];
  const temp = card.mods.filter(m => m.until >= state.turn && m.until < 9999);
  const atk = temp.reduce((n, m) => n + m.atk, 0);
  const hp = temp.reduce((n, m) => n + (m.hp ?? 0), 0);
  if (atk) chips.push({ label: `${atk > 0 ? '+' : ''}${atk} ATK`, tone: atk > 0 ? 'up' : 'down', title: 'Jusqu’à la fin du tour' });
  if (hp) chips.push({ label: `${hp > 0 ? '+' : ''}${hp} PV`, tone: hp > 0 ? 'up' : 'down', title: 'Jusqu’à la fin du tour' });
  if ((card.daggerStock ?? 0) > 0 || def.id.startsWith('custom-1796681086878')) chips.push({ label: `🗡 ${card.daggerStock ?? 0} Dague${(card.daggerStock ?? 0) > 1 ? 's' : ''}`, tone: 'info', title: 'Dagues gardées en marqueurs' });
  if (card.counters > 0) chips.push({ label: `+${card.counters}/+${card.counters}`, tone: 'up', title: 'Marqueurs +1/+1' });
  if (card.furtifTurn === state.turn) chips.push({ label: 'Furtif', tone: 'info', title: 'Ses attaques ce tour-ci ne peuvent pas recevoir de Réaction' });
  if (card.skipUntap) chips.push({ label: 'Bloqué', tone: 'down', title: 'Ne se redressera pas au début du prochain tour de son propriétaire' });
  if (card.noAttackTurn === state.turn) chips.push({ label: 'N’attaque plus', tone: 'down', title: 'Ne peut plus attaquer ce tour-ci' });
  const native = plainText(def.text).toLowerCase();
  for (const k of card.keywords) if (k !== 'Éternel' && !native.includes(k.toLowerCase())) chips.push({ label: k, tone: 'info', title: 'Mot-clé gagné' });
  return chips;
}

/** Raison courte d'une cible d'attaque refusée (étiquette sur la carte). */
export function shortReason(reason: string | null): string {
  if (!reason) return '';
  if (/redress/i.test(reason)) return 'Redressé';
  if (/Furtif/i.test(reason)) return 'Furtif';
  if (/Inciblable/i.test(reason)) return 'Inciblable';
  if (/Bjorn/i.test(reason)) return 'Doit viser le Héros';
  if (/Fumig/i.test(reason)) return 'Protégé';
  return 'Impossible';
}

/** Aperçu d'un combat : ce que la cible et l'attaquant vont subir. */
export function combatPreview(state: GameState, attacker: string | 'hero', targetUid: string, riposte: boolean, heroAtk: number): { target: string; back: string } {
  const atk = attacker === 'hero' ? heroAtk : attackOf(state, attacker);
  const hp = healthOf(state, targetUid);
  const target = atk >= hp ? 'meurt ☠' : `−${atk}`;
  if (!riposte) return { target, back: 'pas de riposte' };
  const back = attackOf(state, targetUid);
  if (attacker === 'hero') return { target, back: back ? `ton Héros −${back}` : 'riposte 0' };
  return { target, back: back >= healthOf(state, attacker) ? `ton perso meurt ☠` : back ? `ton perso −${back}` : 'riposte 0' };
}

/* ---------- Journal ---------- */

type Filter = 'all' | 'combat' | 'cards' | 'spire' | 'life';
const FILTERS: [Filter, string][] = [['all', 'Tout'], ['combat', 'Combat'], ['cards', 'Cartes'], ['spire', 'Spire'], ['life', 'PV']];
const ICON: Record<string, string> = { play: '▶', attack: '⚔', damage: '✸', destroy: '✕', turn: '⟳', spire: '▲', info: '•', manual: '✎', end: '★' };
const keep = (f: Filter, e: LogEntry) => f === 'all'
  || (f === 'combat' && (e.kind === 'attack' || e.kind === 'damage' || e.kind === 'destroy'))
  || (f === 'cards' && (e.kind === 'play' || e.kind === 'destroy'))
  || (f === 'spire' && (e.kind === 'spire' || /Spire \d → \d/.test(e.text)))
  || (f === 'life' && (e.kind === 'damage' || /PV/.test(e.text)));

export function LogPanel({ state, viewer, onHoverRefs, onClose }: { state: GameState; viewer: PlayerIndex; onHoverRefs: (refs: string[]) => void; onClose: () => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [copied, setCopied] = useState(false);
  const turns = useMemo(() => {
    const groups: { turn: number; player: PlayerIndex | null; lines: LogEntry[] }[] = [];
    for (const e of state.log) {
      if (!keep(filter, e)) continue;
      let g = groups[groups.length - 1];
      if (!g || g.turn !== e.turn) { g = { turn: e.turn, player: e.turn ? state.active : null, lines: [] }; groups.push(g); }
      g.lines.push(e);
    }
    return groups.reverse();
  }, [state.log, filter, state.active]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(reportText(state, viewer)); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  };
  return (
    <div className="journal" onClick={e => e.stopPropagation()}>
      <div className="journal-head">
        <b>Journal de partie</b>
        <button className="journal-copy" onClick={copy} title="Copie le journal et l’état de la partie : colle-le pour signaler un bug">{copied ? 'Copié ✓' : '📋 Copier les logs'}</button>
        <button className="journal-x" onClick={onClose} aria-label="Fermer">×</button>
      </div>
      <div className="journal-filters">
        {FILTERS.map(([k, label]) => <button key={k} className={filter === k ? 'is-on' : ''} onClick={() => setFilter(k)}>{label}</button>)}
      </div>
      <div className="journal-body">
        {!turns.length && <p className="journal-empty">Rien pour l’instant.</p>}
        {turns.map(g => (
          <div key={g.turn} className="journal-turn">
            <div className="journal-turnHead">{g.turn ? `Tour ${g.turn}` : 'Début de partie'}</div>
            {g.lines.map((e, i) => (
              <div key={i} className={`journal-line k-${e.kind}${e.player === viewer ? ' is-mine' : e.player !== null ? ' is-theirs' : ''}${e.blocked ? ' is-blocked' : ''}`}
                style={{ paddingLeft: 8 + (e.depth ?? 0) * 18 }}
                onMouseEnter={() => e.refs && onHoverRefs(e.refs)} onMouseLeave={() => onHoverRefs([])}>
                <span className="journal-ico">{e.blocked ? '⛨' : ICON[e.kind] ?? '•'}</span>
                <span>{e.text}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Texte à coller à Claude : état de la partie puis journal complet, indenté. */
export function reportText(state: GameState, viewer: PlayerIndex): string {
  const side = (p: PlayerIndex) => {
    const pl = state.players[p];
    const board = pl.board.map(u => `${defOf(state, u).name} ${attackOf(state, u)}/${healthOf(state, u)}${state.cards[u].exhausted ? ' (engagé)' : ''}`).join(', ') || 'rien';
    const hand = p === viewer ? ` · main : ${pl.hand.map(u => defOf(state, u).name).join(', ') || 'vide'}` : ` · main : ${pl.hand.length} cartes`;
    return `${pl.name} : ${pl.heroHealth}/${pl.heroMaxHealth} PV · Spire ${pl.spire} · terrain : ${board}${hand}`;
  };
  const lines = state.log.map(e => `${'  '.repeat(e.depth ?? 0)}[T${e.turn}] ${e.text}`);
  return [`Gwendalavir's Battle — état au tour ${state.turn} (actif : ${state.players[state.active].name})`, side(0), side(1), '', 'Journal :', ...lines].join('\n');
}
