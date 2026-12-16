import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { Action, Answer, CardDef, GameState, PlayedEntry, PlayerIndex, Target } from '../engine/types';
import { HERO_ATTACKER } from '../engine/types';
import {
  abilitiesOf, applyAction, attackOf, cannotAttackReason, cannotHeroPowerReason, cannotPlayReason, cannotTargetReason, cannotUltimateReason,
  costOf, defOf, healthOf, heroAttackOf, heroDefOf, heroPowerOf, interceptorsOf, isSummoningSick, manaAvailable, manaTotal, manualNote, other,
} from '../engine/game';
import { RULES } from '../engine/rules';
import { categoryOf } from '../engine/core';
import { isQuick, plainText } from '../engine/keywords';
import { quickPlayable } from '../engine/effects';
import { canRiposte } from '../engine/game';
import { SettingsTab } from './audio';
import { playmatUrl } from './playmat';
import { LogPanel, chipsFor, combatPreview, keywordsOf, shortReason, spireTiersOf } from './gameUx';
import { CardBack, CardView, type CardStats } from './CardView';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { cardPalette } from './cardStyle';
import { cardImage } from '../data/images';

/** Partie en ligne : l'état vient du réseau, le joueur local est toujours en bas. */
export interface OnlineView {
  seat: PlayerIndex;
  state: GameState;
  isHost: boolean;
  act: (action: Action) => string | null;
  /** Message réseau (connexion perdue…) */
  notice: string | null;
}

interface Props {
  initial: GameState;
  hotseat: boolean;
  onRematch: () => void;
  onQuit: () => void;
  online?: OnlineView;
}

const STAGE_W = 1920;
const STAGE_H = 1080;
const BOARD_SIZE = 112;
const HAND_SIZE = 120;
const LEG_SIZE = 88;
const ZOOM_SIZE = 420;
const HISTORY_LIMIT = 100;

/* Positions sur la scène (maquette validée) : [joueur du haut, joueur du bas]. */
const POS = {
  hero: [76, 812],
  row: [290, 630],
  spire: [96, 600],
  legs: [84, 842],
  legsTitle: [216, 820],
  pile: [104, 756],
} as const;

type DragFrom = 'hand' | 'board' | 'hero';
type Point = { x: number; y: number };
/** Blessure (ou soin) affichée par-dessus une carte ou un Héros. */
interface Hit { id: number; x: number; y: number; amount: number; heal: boolean }

/** Image vide : remplace l'aperçu du navigateur pendant un glisser d'attaque (la flèche suffit). */
const EMPTY_DRAG_IMAGE = typeof Image !== 'undefined' ? Object.assign(new Image(), { src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }) : null;
let hitCounter = 0;
const SHOW_LABEL: Record<PlayedEntry['how'], string> = { card: 'joue', ultimate: 'joue l’Ultime', power: 'utilise son pouvoir', ability: 'utilise', sacrifice: 'sacrifie' };
type Hover = { def: CardDef; stats?: CardStats; note?: string; owner?: PlayerIndex } | null;
/** Bouclier qui éclate quand des blessures sont réduites ou bloquées. */
interface Block { id: number; x: number; y: number; from: number; to: number; why: string }
/** Animation d'une carte jouée : son élément, et une onde de choc pour un Ultime ou un personnage unique. */
interface PlayFx { id: number; x: number; y: number; el: string; wave: boolean }
const ELEMENT_FX: Record<string, string> = { Jaune: 'foudre', Bleu: 'eau', Rouge: 'feu', Violet: 'ombre', Vert: 'vent', Marron: 'terre' };

export function GameScreen({ initial, hotseat: localHotseat, onRematch, onQuit, online }: Props) {
  const [history, setHistory] = useState<GameState[]>([initial]);
  const state = online ? online.state : history[history.length - 1];
  const hotseat = online ? false : localHotseat;
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover>(null);
  /** Carte de la main survolée : ses cibles de blessures s'affichent en surbrillance. */
  const [handHover, setHandHover] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [discardOf, setDiscardOf] = useState<PlayerIndex | null>(null);
  const [handDiscard, setHandDiscard] = useState<string[] | null>(null);
  const [mulligan, setMulligan] = useState<string[]>([]);
  const [drag, setDrag] = useState<{ uid: string; from: DragFrom } | null>(null);
  // Réaction : le joueur qui ne joue pas prend la main pour jouer une carte rapide.
  const [reactor, setReactor] = useState(false);
  const [revealedFor, setRevealedFor] = useState<PlayerIndex | null>(null);
  const [scale, setScale] = useState(1);
  const [picked, setPicked] = useState<string[]>([]);
  // Répartition des blessures en cours (Orage fulminant…) : cible → blessures.
  const [alloc, setAlloc] = useState<Record<string, number>>({});
  const [showHistory, setShowHistory] = useState(false);
  // Carte jouée par l'adversaire, montrée au milieu quelques secondes.
  const [showcase, setShowcase] = useState<PlayedEntry | null>(null);
  const lastPlayed = useRef<number>(state.played?.[state.played.length - 1]?.n ?? 0);
  // Carte agrandie dans les fenêtres (mulligan, défausse, choix de cartes…).
  const [bigCard, setBigCard] = useState<CardDef | null>(null);
  // Flèche d'attaque (coordonnées de la scène 1920 × 1080).
  const [aim, setAim] = useState<{ from: Point; to: Point } | null>(null);
  // Cible survolée pendant une attaque (glisser ou clic) : mise en surbrillance.
  const [aimed, setAimed] = useState<string | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [playFx, setPlayFx] = useState<PlayFx[]>([]);
  // Perso (ou Héros) survolé prêt à attaquer : ses cibles s'affichent avant même de le sélectionner.
  const [attackHover, setAttackHover] = useState<string | null>(null);
  // Cartes de la ligne de journal survolée.
  const [logRefs, setLogRefs] = useState<Set<string>>(new Set());
  const [banner, setBanner] = useState<{ key: number; title: string; sub: string } | null>(null);
  const [quake, setQuake] = useState(false);
  // « Voir le plateau » : cache les fenêtres (choix, réaction, interception…) pour regarder le jeu.
  const [peek, setPeek] = useState(false);

  const [shaking, setShaking] = useState<Set<string>>(new Set());
  const stageRef = useRef<HTMLDivElement>(null);
  const rects = useRef<Map<string, Point>>(new Map());
  const prevState = useRef<GameState>(state);
  const toastTimer = useRef<number>(0);

  // Le joueur qui a la main est toujours en bas de l'écran.
  // Question d'un effet : c'est le joueur interrogé qui a la main.
  const ask = state.resolving?.ask ?? null;
  const viewer: PlayerIndex = online ? online.seat
    : state.phase === 'mulligan' ? state.mulliganPlayer
      : ask ? ask.player
        : state.pending ? state.pending.defender
          : reactor ? other(state.active) : state.active;
  // En ligne, chacun ne répond qu'à ce qui le concerne.
  const myAsk = !!ask && ask.player === viewer;
  const myMulligan = state.phase === 'mulligan' && state.mulliganPlayer === viewer;
  const myIntercept = state.pending?.kind === 'intercept' && state.pending.defender === viewer;
  const myRespond = state.pending?.kind === 'respond' && state.pending.defender === viewer;
  const waitingFor = online && state.phase !== 'over'
    ? (ask && !myAsk ? ask.player : state.phase === 'mulligan' && !myMulligan ? state.mulliganPlayer : state.pending && !myIntercept && !myRespond ? state.pending.defender : null)
    : null;
  const top = other(viewer);
  const needsPass = hotseat && state.phase !== 'over' && revealedFor !== viewer;
  const myTurn = viewer === state.active && !reactor && state.phase === 'playing';
  const canAct = !needsPass && state.phase === 'playing' && !state.pending && !ask;
  const targetKey = (t: Target) => (t.kind === 'hero' ? `h${t.player}` : t.uid);
  const askTargets = new Set((ask?.kind === 'target' || ask?.kind === 'distribute') && !needsPass && myAsk ? (ask.targets ?? []).map(targetKey) : []);
  const allocTotal = Object.values(alloc).reduce((n, v) => n + v, 0);
  /** Clic sur une cible en surbrillance : la choisir, ou (répartition) lui ajouter 1 blessure. */
  const pickTarget = (t: Target) => {
    if (ask?.kind !== 'distribute') return choose(t);
    const k = targetKey(t);
    if (allocTotal >= (ask.amount ?? 0)) return showToast('Toutes les blessures sont réparties : clic droit sur une cible pour en retirer.');
    if (!alloc[k] && Object.keys(alloc).length >= (ask.maxTargets ?? 99)) return showToast(`${ask.maxTargets} cibles au plus.`);
    setAlloc(a => ({ ...a, [k]: (a[k] ?? 0) + 1 }));
  };
  /** Clic droit pendant une répartition : retire 1 blessure de cette cible. */
  const unpickTarget = (e: ReactMouseEvent, t: Target) => {
    if (ask?.kind !== 'distribute' || !askTargets.has(targetKey(t))) return false;
    e.preventDefault();
    e.stopPropagation();
    const k = targetKey(t);
    setAlloc(a => { const n = { ...a }; if ((n[k] ?? 0) > 1) n[k] -= 1; else delete n[k]; return n; });
    return true;
  };
  const allocBadge = (k: string) => (alloc[k] ? <div className="alloc-badge">+{alloc[k]}</div> : null);
  const choose = (value: Answer) => { if (dispatch({ type: 'CHOOSE', answer: value })) { setPicked([]); setAlloc({}); } };

  // Nouvelle question : la répartition repart de zéro.
  useEffect(() => { setAlloc({}); setPeek(false); }, [state.resolving?.ask, state.pending, state.phase]);

  // Mise en avant des cartes jouées par l'adversaire.
  useEffect(() => {
    const played = state.played ?? [];
    const fresh = played.filter(e => e.n > lastPlayed.current);
    lastPlayed.current = played[played.length - 1]?.n ?? 0;
    if (!fresh.length) return;
    // Animations : élément de la carte, onde de choc pour un Ultime ou un personnage unique.
    const fx: PlayFx[] = [];
    for (const e of fresh) {
      if (e.how !== 'card' && e.how !== 'ultimate') continue;
      const def = state.defs[e.defId];
      if (!def) continue;
      const onBoard = [...state.players[e.player].board].reverse().find(u => state.cards[u]?.defId === e.defId);
      const at = (onBoard && rects.current.get(onBoard)) || { x: 960, y: 541 };
      const wave = e.how === 'ultimate' || (def.unique && categoryOf(def) === 'ally');
      const el = ELEMENT_FX[def.color] ?? '';
      if (el || wave) fx.push({ id: ++hitCounter, x: at.x, y: at.y, el, wave });
    }
    if (fx.length) {
      setPlayFx(f => [...f, ...fx]);
      const ids = new Set(fx.map(f => f.id));
      window.setTimeout(() => setPlayFx(f => f.filter(x => !ids.has(x.id))), 1800);
    }
    const last = fresh[fresh.length - 1];
    // La carte demande des choix : elle ne s'affiche au centre qu'une fois les choix faits.
    if (state.resolving) { pendingShowcase.current = last; return; }
    setShowcase(last);
    const t = window.setTimeout(() => setShowcase(null), last.player === viewer ? 1300 : 2600);
    return () => window.clearTimeout(t);
  }, [state.played]); // eslint-disable-line react-hooks/exhaustive-deps

  // Carte mise en avant après la fin de ses choix.
  const pendingShowcase = useRef<PlayedEntry | null>(null);
  useEffect(() => {
    if (state.resolving) { setShowcase(null); return; }
    const e = pendingShowcase.current;
    if (!e) return;
    pendingShowcase.current = null;
    setShowcase(e);
    const t = window.setTimeout(() => setShowcase(null), e.player === viewer ? 1300 : 2600);
    return () => window.clearTimeout(t);
  }, [!!state.resolving]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bannière au début de chaque tour.
  useEffect(() => {
    if (state.phase !== 'playing' || !state.turn) return;
    if (online && state.active !== online.seat) return;
    const p = state.players[state.active];
    setBanner({ key: state.turn, title: online ? 'Ton tour' : `Tour de ${p.name}`, sub: `Tour ${state.turn} · Spire ${p.spire}` });
    const t = window.setTimeout(() => setBanner(null), 1700);
    return () => window.clearTimeout(t);
  }, [state.turn, state.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  /** Point de l'écran → coordonnées de la scène. */
  const toStage = useCallback((clientX: number, clientY: number): Point => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { x: clientX, y: clientY };
    return { x: ((clientX - r.left) / r.width) * STAGE_W, y: ((clientY - r.top) / r.height) * STAGE_H };
  }, []);
  const centerOf = useCallback((el: Element): Point => {
    const r = el.getBoundingClientRect();
    return toStage(r.left + r.width / 2, r.top + r.height / 2);
  }, [toStage]);

  // Position de chaque carte du terrain et des Héros, mémorisée après chaque rendu
  // (pour placer l'animation même si la carte vient d'être détruite).
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const next = new Map<string, Point>();
    stage.querySelectorAll<HTMLElement>('[data-hit]').forEach(el => next.set(el.dataset.hit!, centerOf(el)));
    // Blessures et soins depuis l'état précédent.
    const before = prevState.current;
    if (before !== state) {
      const found: Hit[] = [];
      const shake = new Set<string>();
      for (const pl of [0, 1] as PlayerIndex[]) {
        const delta = before.players[pl].heroHealth - state.players[pl].heroHealth;
        const at = next.get(`h${pl}`) ?? rects.current.get(`h${pl}`);
        if (delta && at) { found.push({ id: ++hitCounter, ...at, amount: Math.abs(delta), heal: delta < 0 }); if (delta > 0) shake.add(`h${pl}`); }
        if (delta >= 5) { setQuake(true); window.setTimeout(() => setQuake(false), 500); }
      }
      // Blessures réduites ou bloquées (prévention, Robuste, boucliers…) : bulle dorée.
      if (state.log.length > before.log.length) {
        const fresh: Block[] = [];
        for (const e of state.log.slice(before.log.length)) {
          if (!e.blocked) continue;
          const at = next.get(e.blocked.target) ?? rects.current.get(e.blocked.target);
          if (at) fresh.push({ id: ++hitCounter, ...at, from: e.blocked.from, to: e.blocked.to, why: e.blocked.why });
        }
        if (fresh.length) {
          setBlocks(b => [...b, ...fresh]);
          const ids = new Set(fresh.map(f => f.id));
          window.setTimeout(() => setBlocks(b => b.filter(x => !ids.has(x.id))), 1700);
        }
      }
      for (const pl of [0, 1] as PlayerIndex[]) {
        for (const uid of before.players[pl].board) {
          const old = before.cards[uid];
          const now = state.cards[uid];
          const at = rects.current.get(uid) ?? next.get(uid);
          if (!old || !at) continue;
          const died = !now || now.zone !== 'board';
          const delta = died ? Math.max(1, healthOf(before, uid) - old.damage) : now.damage - old.damage;
          // Une carte détruite par un effet (pas des blessures) n'affiche rien.
          if (died && !(state.log.slice(before.log.length).some(l => /blessure|attaque|réplique/i.test(l.text)))) continue;
          if (delta) { found.push({ id: ++hitCounter, ...at, amount: Math.abs(delta), heal: delta < 0 }); if (delta > 0 && !died) shake.add(uid); }
        }
      }
      if (found.length) {
        setHits(h => [...h, ...found]);
        const ids = new Set(found.map(f => f.id));
        window.setTimeout(() => setHits(h => h.filter(x => !ids.has(x.id))), 1100);
      }
      if (shake.size) {
        setShaking(shake);
        window.setTimeout(() => setShaking(new Set()), 450);
      }
      prevState.current = state;
    }
    rects.current = next;
  });

  // Pendant un glisser d'attaque, la flèche suit la souris.
  useEffect(() => {
    if (!aim) return;
    const move = (e: DragEvent | MouseEvent) => {
      if (e.clientX === 0 && e.clientY === 0) return; // dernier événement d'un glisser
      const to = toStage(e.clientX, e.clientY);
      setAim(a => (a ? { ...a, to } : a));
    };
    document.addEventListener('dragover', move);
    document.addEventListener('mousemove', move);
    return () => { document.removeEventListener('dragover', move); document.removeEventListener('mousemove', move); };
  }, [!!aim, toStage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Attaquant sélectionné au clic : la flèche part de lui.
  useEffect(() => {
    if (drag) return;
    if (!selected) { setAim(null); setAimed(null); return; }
    const el = stageRef.current?.querySelector(`[data-hit="${selected === HERO_ATTACKER ? `h${state.active}` : selected}"]`);
    if (el) { const from = centerOf(el); setAim({ from, to: from }); }
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const showToast = useCallback((text: string) => {
    setToast(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const dispatch = useCallback((action: Action) => {
    const result = applyAction(state, action);
    if (result.error) {
      showToast(result.error);
      return false;
    }
    if (online) {
      const error = online.act(action);
      if (error) { showToast(error); return false; }
      return true;
    }
    setHistory(h => [...h.slice(-HISTORY_LIMIT), result.state]);
    return true;
  }, [state, showToast, online]);

  const undo = useCallback(() => {
    setHistory(h => (h.length > 1 ? h.slice(0, -1) : h));
    setSelected(null);
  }, []);

  // Changement de joueur : on oublie la sélection, le survol (il pourrait montrer la main de l'autre) et les choix en cours.
  useEffect(() => {
    setSelected(null);
    setHover(null);
    setHandDiscard(null);
    setMulligan([]);
    setPicked([]);
  }, [viewer, state.turn]);

  useEffect(() => {
    if (selected && selected !== HERO_ATTACKER && state.cards[selected]?.zone !== 'board') setSelected(null);
  }, [selected, state]);

  useEffect(() => {
    if (state.phase !== 'playing') setReactor(false);
  }, [state.phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
      else if (e.key === 'Escape') { setSelected(null); setMenu(null); setDiscardOf(null); setHandDiscard(null); }
      else if (e.key.toLowerCase() === 'v') setPeek(v => !v)
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); spaceRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);
  const spaceRef = useRef<() => void>(() => undefined);

  const statsOf = (uid: string): CardStats => {
    const def = defOf(state, uid);
    return { attack: attackOf(state, uid), health: healthOf(state, uid), baseAttack: def.attack, baseHealth: def.health };
  };

  const hoverCard = (uid: string) => {
    const card = state.cards[uid];
    const onBoard = card.zone === 'board';
    const notes = [
      onBoard && card.keywords.length ? `Mots-clés actifs : ${card.keywords.join(', ')}` : '',
      onBoard && card.exhausted ? 'Engagée : peut être attaquée.' : '',
      onBoard && isSummoningSick(state, uid) ? 'Vient d’arriver : ni attaque ni effet ce tour-ci.' : '',
      card.zone === 'mana' && card.flipped ? 'Ultime déjà joué : reste une carte de mana.' : '',
      onBoard && card.counters > 0 ? `Compteurs : ${card.counters}.` : '',
      card.zone === 'hand' && costOf(state, uid) !== defOf(state, uid).spire ? `Coût actuel : ${costOf(state, uid)} volonté.` : '',
      manualNote(defOf(state, uid)) ? `Effet à appliquer à la main : ${manualNote(defOf(state, uid))}` : '',
    ].filter(Boolean).join(' ');
    setHover({ def: defOf(state, uid), stats: onBoard ? statsOf(uid) : undefined, note: notes || undefined, owner: card.owner });
  };
  /** Survol d'une carte dans une fenêtre : elle s'affiche en grand à côté. */
  const bigProps = (def: CardDef) => ({ onMouseEnter: () => setBigCard(def), onMouseLeave: () => setBigCard(null) });
  // Pendant un choix de cible (ex. répartir les blessures d'Orage fulminant), les cibles ne s'agrandissent pas.
  const hoverProps = (uid: string) => ({ onMouseEnter: () => !drag && !askTargets.has(uid) && hoverCard(uid), onMouseLeave: () => setHover(null) });

  const openMenu = (e: ReactMouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  /* ---------- Attaques ---------- */

  const attack = (target: Target, attacker = selected) => {
    if (!attacker) return;
    const reason = cannotAttackReason(state, attacker) ?? cannotTargetReason(state, target, attacker);
    if (reason) return showToast(reason);
    if (dispatch({ type: 'ATTACK', attacker, target })) setSelected(null);
  };

  const select = (attacker: string, e?: ReactMouseEvent) => {
    // Pendant le tour adverse (ou une réponse) : seulement les capacités rapides (Gommeur…).
    if (!myTurn || !canAct) {
      const quick = attacker === HERO_ATTACKER ? [] : abilitiesOf(state, attacker).filter(a => !a.reason);
      if (e && quick.length) openMenu(e, [{ label: defOf(state, attacker).name, header: true }, ...quick.map(ab => ({ label: ab.label, action: () => dispatch({ type: 'ABILITY', uid: attacker, index: ab.index }) }))]);
      return;
    }
    if (selected === attacker) return setSelected(null);
    const reason = cannotAttackReason(state, attacker);
    const abilities = attacker === HERO_ATTACKER ? [] : abilitiesOf(state, attacker);
    // Carte avec une capacité : petit menu « Attaquer / capacité ».
    if (e && abilities.length) {
      return openMenu(e, [
        { label: defOf(state, attacker).name, header: true },
        { label: 'Attaquer', action: () => setSelected(attacker), disabled: !!reason, title: reason ?? undefined },
        ...abilities.map(ab => ({ label: ab.label, action: () => dispatch({ type: 'ABILITY', uid: attacker, index: ab.index }), disabled: !!ab.reason, title: ab.reason ?? undefined })),
      ]);
    }
    if (reason) return showToast(reason);
    setSelected(attacker);
  };

  /* ---------- Glisser-déposer ---------- */

  const dragSource = (uid: string, from: DragFrom, enabled: boolean) => ({
    draggable: enabled,
    onDragStart: (e: ReactDragEvent) => {
      e.dataTransfer.setData('text/plain', uid);
      e.dataTransfer.effectAllowed = 'move';
      setMenu(null);
      setHover(null);
      setSelected(null);
      setDrag({ uid, from });
      if (from !== 'hand') {
        if (EMPTY_DRAG_IMAGE) e.dataTransfer.setDragImage(EMPTY_DRAG_IMAGE, 0, 0);
        const start = centerOf(e.currentTarget);
        setAim({ from: start, to: toStage(e.clientX, e.clientY) });
      }
    },
    onDragEnd: () => { setDrag(null); setAim(null); setAimed(null); },
  });

  /** onOver : appelé tant qu'une carte acceptée survole la cible (surbrillance de la cible visée). */
  const dropTarget = (accept: (d: { uid: string; from: DragFrom }) => boolean, onDrop: (uid: string) => void, onOver?: () => void) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (drag && accept(drag)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        onOver?.();
      }
    },
    onDrop: (e: ReactDragEvent) => {
      if (!drag || !accept(drag)) return;
      e.preventDefault();
      e.stopPropagation();
      const { uid } = drag;
      setDrag(null);
      setAim(null);
      setAimed(null);
      onDrop(uid);
    },
  });
  const isAttackDrag = (d: { from: DragFrom }) => d.from === 'board' || d.from === 'hero';

  /* ---------- Main ---------- */

  const clickHand = (uid: string) => {
    if (needsPass) return;
    if (askTargets.has(uid)) return pickTarget({ kind: 'card', uid });
    if (handDiscard) {
      setHandDiscard(handDiscard.includes(uid) ? handDiscard.filter(u => u !== uid) : [...handDiscard, uid]);
      return;
    }
    dispatch({ type: 'PLAY_CARD', uid });
  };

  const endTurn = () => {
    if (!myTurn || !canAct) return;
    setSelected(null);
    const excess = state.players[viewer].hand.length - RULES.handLimit;
    if (excess > 0) {
      if (!handDiscard) return setHandDiscard([]);
      if (handDiscard.length !== excess) return showToast(`Choisis ${excess} carte${excess > 1 ? 's' : ''} à défausser.`);
      if (dispatch({ type: 'END_TURN', discard: handDiscard })) setHandDiscard(null);
      return;
    }
    dispatch({ type: 'END_TURN' });
  };

  /* ---------- Menus (clic sur une carte) ---------- */

  const cardMenu = (e: ReactMouseEvent, uid: string) => {
    const card = state.cards[uid];
    const def = defOf(state, uid);
    const items: MenuItem[] = [{ label: def.name, header: true }];
    if (card.zone === 'board' || card.zone === 'mana') {
      for (const ab of abilitiesOf(state, uid)) items.push({ label: ab.label, action: () => dispatch({ type: 'ABILITY', uid, index: ab.index }), disabled: !!ab.reason, title: ab.reason ?? undefined });
    }
    if (card.zone === 'hand') {
      const why = cannotPlayReason(state, uid);
      items.push({ label: `Jouer (${costOf(state, uid)} volonté)`, action: () => dispatch({ type: 'PLAY_CARD', uid }), disabled: !!why, title: why ?? undefined });
    } else if (card.zone === 'mana') {
      const ult = cannotUltimateReason(state, uid);
      items.push({ label: 'Jouer l’Ultime', action: () => dispatch({ type: 'ULTIMATE', uid }), disabled: !!ult, title: ult ?? undefined });
    }
    if (items.length === 1) items.push({ label: 'Aucune action possible', action: () => undefined, disabled: true });
    openMenu(e, items);
  };

  const heroMenu = (e: ReactMouseEvent, player: PlayerIndex) => {
    const p = state.players[player];
    openMenu(e, [
      { label: heroDefOf(state, player)?.name ?? p.name, header: true },
      { label: 'Abandonner la partie', action: () => dispatch({ type: 'CONCEDE', player }), danger: true, disabled: online ? player !== viewer : false },
    ]);
  };

  /* ---------- Rendu ---------- */

  const side = (player: PlayerIndex, pos: 0 | 1) => {
    const p = state.players[player];
    const mine = pos === 1;
    const heroDef = heroDefOf(state, player);
    const pal = heroDef ? cardPalette(heroDef) : null;
    const heroImage = heroDef ? heroDef.image ?? cardImage(heroDef.id) : undefined;
    const enemyOfActive = player !== state.active;
    const heroTargetable = !!attackerNow && enemyOfActive && myTurn && !cannotTargetReason(state, { kind: 'hero', player }, attackerNow);
    const heroCanAttack = mine && myTurn && !cannotAttackReason(state, HERO_ATTACKER);
    const powerUsed = state.turn > 0 && p.heroPowerTurn === state.turn;
    const power = heroPowerOf(state, player);
    const powerWhy = cannotHeroPowerReason(state, player);
    const heroStyle = {
      '--hero-top': pal ? pal.light : '#6a8fb5',
      '--hero-bottom': pal ? pal.inkDark : '#1b2837',
      ...(heroImage ? { backgroundImage: `url("${heroImage.replace(/["\\\n\r]/g, '')}")` } : {}),
    } as CSSProperties;
    const slots = Array.from({ length: RULES.boardSlots }, (_, i) => p.board[i] ?? null);

    return (
      <>
        {/* Spire */}
        <div className="spire" style={{ top: POS.spire[pos] }}>
          <h5>{mine ? 'Ta Spire' : 'Spire adverse'}</h5>
          {(p.verrou ?? 0) > 0 && <div className="verrou-chip" title="Compteurs Verrou : chaque montée de Spire en retire un à la place">🔒 Verrou × {p.verrou}</div>}
          {Array.from({ length: RULES.spireMax - RULES.spireMin + 1 }, (_, i) => i + RULES.spireMin).map(i => (
            <div key={i} className={`spire-cell${i === p.spire ? ' is-now' : ''}${tierHint && hover?.owner === player && tierHint.has(i) ? ' is-hint' : ''}`}>
            {i === p.spire && <span className="spire-arrow" aria-label="Spire actuelle">▶</span>}
            <div className={`spire-step${i <= 2 ? ' is-low' : i < RULES.ultimateSpire ? ' is-high' : ''}${i < p.spire ? ' is-done' : ''}${i === p.spire ? ' is-now' : ''}${i === RULES.ultimateSpire ? ' is-ult' : ''}${p.lockedTier && p.lockedTier.until >= state.turn && p.lockedTier.level === i ? ' is-locked' : ''}`}
              title={p.lockedTier && p.lockedTier.until >= state.turn && p.lockedTier.level === i ? 'Spire verrouillée : à ce niveau, les effets « ➔ Spire » de ce joueur ne marchent pas.' : undefined}>
              <b>{i === RULES.ultimateSpire ? `${i} ✦` : i}{p.lockedTier && p.lockedTier.until >= state.turn && p.lockedTier.level === i ? ' 🔒' : ''}</b>
              <small>{i <= 2 ? 'Basse' : i < RULES.ultimateSpire ? 'Haute' : 'Ultime'}</small>
            </div>
            </div>
          ))}
        </div>

        {/* Héros */}
        <div className={`heroWrap${player === state.active && state.phase === 'playing' ? ' is-active' : ''}`} style={{ top: POS.hero[pos] }}>
          {player === state.active && state.phase === 'playing' && <div className="turn-flag">{mine ? 'À toi de jouer' : `Au tour de ${p.name}`}</div>}
          {/* Cartes attachées au Héros (Sabre d'Edwin) : le Héros devant, la carte attachée dessous, décalée. */}
          {heroDef && (p.heroAttached?.length ?? 0) > 0 && (
            <div className="hero-stack">
              {p.heroAttached!.map((d, i) => state.defs[d] && (
                <div key={i} className="hero-stack-back" style={{ '--i': i } as CSSProperties}
                  onMouseEnter={() => setHover({ def: state.defs[d], note: `Attaché à ${heroDef.name}.` })} onMouseLeave={() => setHover(null)}>
                  <CardView def={state.defs[d]} size={104} />
                </div>
              ))}
              <div className="hero-stack-front" onMouseEnter={() => setHover({ def: heroDef })} onMouseLeave={() => setHover(null)}>
                <CardView def={heroDef} size={104} />
              </div>
            </div>
          )}
          <div className="hero-name">
            {p.deckName && <small className="deck-name" title={`Deck joué : ${p.deckName}`}>{p.deckName}</small>}
            {heroDef?.name ?? p.name}<br /><small style={{ fontSize: 13, opacity: .8 }}>{p.name}</small>
          </div>
          <div
            data-hit={`h${player}`}
            onDragLeave={e => !e.currentTarget.contains(e.relatedTarget as Node | null) && setAimed(a => (a === `h${player}` ? null : a))}
            onPointerEnter={() => heroTargetable && setAimed(`h${player}`)}
            onPointerLeave={() => setAimed(a => (a === `h${player}` ? null : a))}
            className={`portrait${logRefs.has(`h${player}`) ? ' is-logref' : ''}${aimed === `h${player}` ? ' is-aimed' : ''}${shaking.has(`h${player}`) ? ' is-hit' : ''}${p.heroExhausted ? ' is-tapped' : ''}${selected === HERO_ATTACKER && mine ? ' is-selected' : ''}${heroTargetable || previewTargets.has(`h${player}`) ? ' is-target' : ''}${askTargets.has(`h${player}`) ? ' is-choice' : ''}`}
            style={heroStyle}
            onClick={() => (askTargets.has(`h${player}`) ? pickTarget({ kind: 'hero', player }) : mine ? select(HERO_ATTACKER) : heroTargetable && attack({ kind: 'hero', player }))}
            onContextMenu={e => unpickTarget(e, { kind: 'hero', player }) || heroMenu(e, player)}
            onMouseEnter={() => { if (heroCanAttack && canAct) setAttackHover(HERO_ATTACKER); if (heroDef && !drag && !askTargets.has(`h${player}`)) setHover({ def: heroDef, owner: player, note: `PV ${p.heroHealth} / ${p.heroMaxHealth}${p.shields ? ` · ${p.shields} bouclier${p.shields > 1 ? 's' : ''}` : ''}` }); }}
            onMouseLeave={() => { setHover(null); setAttackHover(a => (a === HERO_ATTACKER ? null : a)); }}
            {...(mine ? dragSource(HERO_ATTACKER, 'hero', heroCanAttack && canAct) : dropTarget(d => isAttackDrag(d) && enemyOfActive, uid => attack({ kind: 'hero', player }, uid), () => aimed !== `h${player}` && setAimed(`h${player}`)))}
          >
            {!heroImage && <div className="portrait-noArt" />}
          </div>
          {allocBadge(`h${player}`)}
          {aimed === `h${player}` && heroTargetable && attackerNow && <div className="preview-chip">−{attackerNow === HERO_ATTACKER ? heroAttackOf(state, state.active) : attackOf(state, attackerNow)}</div>}
          {p.shields > 0 && <div className="hero-shield" title="Boucliers">{p.shields}</div>}
          {p.prevent > 0 && p.preventUntil >= state.turn && <div className="hero-prevent" title="Blessures encore prévenues ce tour (Héros et permanents)">🛡 {p.prevent}</div>}
          {heroAttackOf(state, player) > 0 && <div className="hero-atk" title="ATK du Héros">{heroAttackOf(state, player)}</div>}
          <div className="hero-hp" title="Points de vie">{p.heroHealth}</div>
          <button
            className="hero-power"
            disabled={!mine || !myTurn || !canAct || !!powerWhy}
            title={heroDef ? `Pouvoir : ${heroDef.text.replace(/<[^>]+>/g, '')}` : ''}
            onClick={() => dispatch({ type: 'HERO_POWER', player })}
            onMouseEnter={() => heroDef && setHover({ def: heroDef, note: powerUsed ? 'Pouvoir déjà utilisé ce tour-ci.' : power ? `Pouvoir (${power.cost} volonté, une fois par tour) : ${power.label}.` : 'Pouvoir : effet à appliquer à la main (une fois par tour).' })}
            onMouseLeave={() => setHover(null)}
          >
            {powerUsed ? 'Pouvoir utilisé' : power ? `Pouvoir · ${power.cost}` : 'Pouvoir'}
          </button>
        </div>

        {/* Légendaires (mana) */}
        <div className="legs-title" style={{ top: POS.legsTitle[pos] }}>
          {mine ? 'Tes légendaires' : 'Légendaires adverses'} · volonté {manaAvailable(state, player)}/{manaTotal(state, player)}
        </div>
        <div className={`legs${mine && mustUltimate ? ' is-must' : ''}`} style={{ top: POS.legs[pos] }}>
          {p.mana.map(uid => {
            const card = state.cards[uid];
            const ultReady = mine && !cannotUltimateReason(state, uid);
            return (
              <div key={uid} className={`leg${card.exhausted ? ' is-tapped' : ''}${ultReady ? ' is-ultimate' : ''}${askTargets.has(uid) ? ' is-choice' : ''}`}
                onClick={e => (askTargets.has(uid) ? pickTarget({ kind: 'card', uid }) : cardMenu(e, uid))} onContextMenu={e => unpickTarget(e, { kind: 'card', uid }) || cardMenu(e, uid)} {...(card.flipped ? {} : hoverProps(uid))}>
                {card.flipped ? <CardBack size={LEG_SIZE} label="✦" /> : <CardView def={defOf(state, uid)} size={LEG_SIZE} />}
              </div>
            );
          })}
        </div>

        {/* Terrain */}
        <div
          className={`row${mine && drag?.from === 'hand' && staysOnBoard(drag.uid) ? ' is-drop' : ''}`}
          style={{ top: POS.row[pos] }}
          {...(mine ? dropTarget(d => d.from === 'hand' && staysOnBoard(d.uid), uid => dispatch({ type: 'PLAY_CARD', uid })) : {})}
        >
          {slots.map((uid, i) => {
            if (!uid) return <div key={`empty${i}`} className="slot slot--empty" />;
            const card = state.cards[uid];
            const refusal = attackerNow && !mine && myTurn ? cannotTargetReason(state, { kind: 'card', uid }, attackerNow) : null;
            const attackable = !!attackerNow && !mine && myTurn && !refusal;
            const refused = !!attackerNow && !mine && myTurn && !!refusal;
            const ready = mine && myTurn && canAct && !cannotAttackReason(state, uid);
            const preview = attackable && aimed === uid ? combatPreview(state, attackerNow === HERO_ATTACKER ? 'hero' : attackerNow!, uid, canRiposte(state, uid, attackerNow!), heroAttackOf(state, state.active)) : null;
            const chips = chipsFor(state, uid);
            const cls = [
              'slot', card.exhausted && 'is-tapped', mine && isSummoningSick(state, uid) && !card.exhausted && 'is-sick',
              selected === uid && 'is-selected', attackable && 'is-attackable', ready && selected !== uid && 'is-ready', askTargets.has(uid) && 'is-choice', shaking.has(uid) && 'is-hit',
              aimed === uid && 'is-aimed', previewTargets.has(uid) && 'is-target', refused && 'is-refused', logRefs.has(uid) && 'is-logref',
            ].filter(Boolean).join(' ');
            const validAim = () => !mine && !cannotTargetReason(state, { kind: 'card', uid }, selected ?? drag?.uid ?? null);
            return (
              <div key={uid} className={cls} data-hit={uid}
                onClick={e => (askTargets.has(uid) ? pickTarget({ kind: 'card', uid }) : mine ? select(uid, e) : attackable ? attack({ kind: 'card', uid }) : selected && showToast(cannotTargetReason(state, { kind: 'card', uid }, selected) ?? ''))}
                onContextMenu={e => unpickTarget(e, { kind: 'card', uid }) || cardMenu(e, uid)}
                onMouseEnter={() => { if (!drag && !askTargets.has(uid)) hoverCard(uid); if (ready) setAttackHover(uid); }}
                onMouseLeave={() => { setHover(null); setAttackHover(a => (a === uid ? null : a)); }}
                {...(mine ? dragSource(uid, 'board', ready) : dropTarget(d => isAttackDrag(d), att => attack({ kind: 'card', uid }, att), () => aimed !== uid && validAim() && setAimed(uid)))}
                onDragLeave={e => !e.currentTarget.contains(e.relatedTarget as Node | null) && setAimed(a => (a === uid ? null : a))}
                onPointerEnter={() => selected && myTurn && validAim() && setAimed(uid)}
                onPointerLeave={() => setAimed(a => (a === uid ? null : a))}
              >
                <CardView def={defOf(state, uid)} size={BOARD_SIZE} stats={statsOf(uid)} />
                {allocBadge(uid)}
                {refused && <div className="refused-tag">{shortReason(refusal)}</div>}
                {preview && <div className="preview-chip">{preview.target}<small>{preview.back}</small></div>}
                {chips.length > 0 && <div className="fx-chips">{chips.map((c, i) => <span key={i} className={`fx-chip fx-${c.tone}`} title={c.title}>{c.label}</span>)}</div>}
              </div>
            );
          })}
        </div>

        {/* Deck et défausse, séparés */}
        <div className="pile" style={{ top: POS.pile[pos] }}>
          <div className="pile-col" title={`Deck : ${p.deck.length} cartes`}>
            <div className="pile-stack" />
            <span>Deck · {p.deck.length}</span>
          </div>
          <button className="pile-col pile-discard" title="Voir la défausse" onClick={() => setDiscardOf(player)}>
            {p.discard.length ? <CardView def={defOf(state, p.discard[p.discard.length - 1])} size={70} /> : <div className="pile-empty" />}
            <span>Défausse · {p.discard.length}</span>
          </button>
        </div>
      </>
    );
  };

  const me = state.players[viewer];
  const handHidden = needsPass;
  const mustUltimate = myTurn && me.spire >= RULES.ultimateSpire && me.mana.some(u => !cannotUltimateReason(state, u));
  const excess = me.hand.length - RULES.handLimit;
  /** La carte reste sur le terrain (personnage, objet, Dessin Éternel) ; sinon elle se joue dans la zone des Dessins. */
  const staysOnBoard = (uid: string) => {
    const def = defOf(state, uid);
    return categoryOf(def) !== 'drawing' || /[ée]ternel/i.test(`${def.subtype} ${plainText(def.text)}`);
  };
  // Attaquant dont on montre les cibles : sélectionné, en cours de glisser, ou simplement survolé.
  const attackerNow: string | null = selected ?? (drag && isAttackDrag(drag) ? drag.uid : null) ?? (myTurn && canAct ? attackHover : null);
  const tierHint = hover ? spireTiersOf(hover.def) : null;
  // Plus rien à faire ce tour-ci : le bouton de fin de tour s'allume.
  const nothingLeft = myTurn && canAct && !mustUltimate
    && !me.hand.some(u => !cannotPlayReason(state, u))
    && !me.board.some(u => !cannotAttackReason(state, u) || abilitiesOf(state, u).some(a => !a.reason))
    && !!cannotAttackReason(state, HERO_ATTACKER) && !!cannotHeroPowerReason(state, viewer);
  spaceRef.current = () => (myRespond && !needsPass ? dispatch({ type: 'PASS' }) : endTurn());
  const hint = state.pending || ask ? null
    : handDiscard ? `Main pleine : choisis ${excess} carte${excess > 1 ? 's' : ''} à défausser, puis « Fin du tour ».`
      : reactor ? 'Réaction : tu peux jouer une carte Réaction avec ta volonté restante.'
        : mustUltimate ? `Spire ${RULES.ultimateSpire} : tu dois jouer un Ultime (clic sur une de tes légendaires) avant de finir ton tour.`
        : selected ? 'Choisis une cible : le Héros adverse ou une carte engagée.'
          : null;
  /** Cibles possibles des blessures de la carte de main survolée (Héros adverse + personnages adverses engagés). */
  const previewTargets = new Set<string>();
  if (handHover && state.cards[handHover]?.zone === 'hand') {
    const text = plainText(defOf(state, handHover).text ?? '');
    if (/inflig/i.test(text) && /blessure/i.test(text)) {
      const foe = other(state.cards[handHover].owner);
      const any = /redress[ée]e?s?\s+ou\s+non/i.test(text);
      previewTargets.add(`h${foe}`);
      for (const u of state.players[foe].board) {
        const c = state.cards[u];
        if (c && categoryOf(defOf(state, u)) === 'ally' && (any || c.exhausted)) previewTargets.add(u);
      }
    }
  }
  const handCards = me.hand;
  const spacing = Math.min(112, 760 / Math.max(1, handCards.length));
  const oppHand = state.players[top].hand.length;

  return (
    <div className={`game${peek ? ' is-peek' : ''}`} onClick={() => setMenu(null)}>
      <div className={`stage${quake ? ' is-quake' : ''}`} ref={stageRef} style={{ '--scale': scale } as CSSProperties}>
        <div className="table"><div className="mat">
          {/* Tapis de jeu : le tien en bas, celui de l'adversaire en haut. */}
          {playmatUrl(state.players[top].playmat ?? null) && <div className="mat-art mat-art--top" style={{ backgroundImage: `url("${playmatUrl(state.players[top].playmat ?? null)}")` }} />}
          {playmatUrl(state.players[viewer].playmat ?? null) && <div className="mat-art" style={{ backgroundImage: `url("${playmatUrl(state.players[viewer].playmat ?? null)}")` }} />}
          <div className="mat-mid" />
        </div></div>

        {/* Main adverse, face cachée */}
        <div className="opp-hand">
          {Array.from({ length: oppHand }, (_, i) => {
            const k = i - (oppHand - 1) / 2;
            return <div key={i} style={{ position: 'absolute', left: 209 + k * 58, transform: `rotate(${-k * 5}deg)`, transformOrigin: '50% -60%' }}><CardBack size={82} label="" /></div>;
          })}
        </div>

        {side(top, 0)}
        {side(viewer, 1)}

        {/* Zone des Dessins : on y joue les Dessins qui ne restent pas en jeu. */}
        <div className={`draw-zone${drag?.from === 'hand' && !staysOnBoard(drag.uid) ? ' is-drop' : ''}`}
          {...dropTarget(d => d.from === 'hand' && !staysOnBoard(d.uid), uid => dispatch({ type: 'PLAY_CARD', uid }))}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4c-7 0-12 4-14 11l-1 5 4-2c7-2 11-7 11-14ZM5 20l7-7" /></svg>
          <span>Dessins</span>
        </div>

        {/* Main du joueur en bas */}
        <div className="hand">
          {handCards.map((uid, i) => {
            const k = i - (handCards.length - 1) / 2;
            const playable = !handHidden && !handDiscard && !ask && !cannotPlayReason(state, uid);
            const chosen = handDiscard?.includes(uid);
            return (
              <div key={uid} className={`hand-card${playable ? ' is-playable' : ''}${chosen ? ' is-chosen' : ''}${askTargets.has(uid) ? ' is-choice' : ''}`}
                style={{ left: 450 - HAND_SIZE / 2 + k * spacing, transform: `rotate(${k * 4}deg) translateY(${Math.abs(k) * 7}px)` }}
                onClick={() => clickHand(uid)}
                onContextMenu={e => !handHidden && cardMenu(e, uid)}
                {...(handHidden ? {} : { onMouseEnter: () => { if (!drag) { hoverCard(uid); setHandHover(uid); } }, onMouseLeave: () => { setHover(null); setHandHover(null); } })}
                {...dragSource(uid, 'hand', !handHidden && !handDiscard && canAct && !cannotPlayReason(state, uid))}
              >
                {handHidden ? <CardBack size={HAND_SIZE} /> : <CardView def={defOf(state, uid)} size={HAND_SIZE} />}
              </div>
            );
          })}
        </div>

        {/* Fin du tour, réaction, infos */}
        {!online && state.phase === 'playing' && !state.pending && !ask && (
          <button className="reactBtn" onClick={() => { setReactor(r => !r); setSelected(null); }}>
            {reactor ? 'Fin de la réaction' : 'Réaction adverse'}
          </button>
        )}
        {myRespond && !needsPass
          ? <button className="endTurn is-pass" onClick={() => dispatch({ type: 'PASS' })} title="Espace">PASSER</button>
          : <button className={`endTurn${nothingLeft ? ' is-done' : ''}`} disabled={!myTurn || !canAct} onClick={endTurn} title={nothingLeft ? 'Plus rien à jouer · Espace' : 'Espace'}>
            FIN<br />DU TOUR
          </button>}
        <div className="turnInfo">TOUR {state.turn}<br />{state.players[state.active].name}</div>
        <div className="topBtns">
          <button onClick={() => setShowHistory(h => !h)} title="Journal détaillé de la partie">Journal</button>
          {!online && <button onClick={undo} title="Annuler la dernière action (Ctrl+Z)">Annuler</button>}
          <SettingsTab onQuit={onQuit} />
        </div>

        {hint && <div className="hint">{hint}</div>}

        {hover && !menu && (
          <div className="zoom">
            <CardView def={hover.def} size={ZOOM_SIZE} stats={hover.stats} />
            {hover.note && <div className="zoom-info">{hover.note}</div>}
            {keywordsOf(hover.def).length > 0 && (
              <div className="zoom-keys">{keywordsOf(hover.def).map(k => <div key={k.name} className="zoom-key"><b>{k.name}</b>{k.text}</div>)}</div>
            )}
          </div>
        )}

        {state.pending?.kind === 'respond' && myRespond && !needsPass && (() => {
          const pend = state.pending;
          const atkPower = pend.attack ? (pend.attack.attacker === HERO_ATTACKER ? heroAttackOf(state, state.active) : attackOf(state, pend.attack.attacker)) : 0;
          const what = pend.attack
            ? `${pend.attack.attacker === HERO_ATTACKER ? `Le Héros de ${state.players[state.active].name}` : defOf(state, pend.attack.attacker).name} (${atkPower} ATK) attaque ${pend.attack.target.kind === 'hero' ? 'ton Héros' : defOf(state, pend.attack.target.uid).name}`
            : pend.uid && state.cards[pend.uid] ? `${state.players[state.active].name} ${pend.ability ? 'utilise la capacité de' : 'joue'} ${defOf(state, pend.uid).name}` : 'Ton adversaire agit';
          // Toutes tes Réactions : cartes de la main (jouables ou non) et capacités rapides de tes cartes en jeu.
          const playable = new Set(quickPlayable(state, viewer));
          const handQuick = me.hand.filter(u => playable.has(u) || (isQuick(defOf(state, u)) && categoryOf(defOf(state, u)) !== 'ally'));
          const abilities = me.board.flatMap(u => abilitiesOf(state, u).filter(a => !a.reason).map(a => ({ uid: u, ...a })));
          return (
            <div className="react-tray" onClick={e => e.stopPropagation()}>
              <div className="react-top">
                {pend.uid && state.cards[pend.uid] && <div className="react-source" {...hoverProps(pend.uid)}><CardView def={defOf(state, pend.uid)} size={92} /></div>}
                <div className="react-what"><small>Réaction possible</small><b>{what}</b></div>
                <button className="btn btn-peek" onClick={e => { e.stopPropagation(); setPeek(true); }} title="Cacher cette fenêtre pour regarder le plateau (touche V)">👁 Voir le plateau</button>
                <button className="btn btn-primary react-pass" onClick={() => dispatch({ type: 'PASS' })}>Passer <kbd>Espace</kbd></button>
              </div>
              <div className="react-cards">
                {!handQuick.length && !abilities.length && <span className="react-none">Aucune Réaction disponible.</span>}
                {handQuick.map(u => {
                  const why = playable.has(u) ? null : cannotPlayReason(state, u) ?? 'Pas jouable maintenant';
                  return (
                    <button key={u} className={`react-card${why ? ' is-off' : ''}`} disabled={!!why} title={why ?? `Jouer ${defOf(state, u).name} (${costOf(state, u)} volonté)`}
                      onClick={() => dispatch({ type: 'PLAY_CARD', uid: u })} {...hoverProps(u)}>
                      <CardView def={defOf(state, u)} size={104} />
                      <span className="react-label">{why ? why : `Jouer · ${costOf(state, u)}`}</span>
                    </button>
                  );
                })}
                {abilities.map(a => (
                  <button key={a.uid + a.index} className="react-card react-ability" title={a.label} onClick={() => dispatch({ type: 'ABILITY', uid: a.uid, index: a.index })} {...hoverProps(a.uid)}>
                    <CardView def={defOf(state, a.uid)} size={104} stats={statsOf(a.uid)} />
                    <span className="react-label">{a.label}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

        {showHistory && <LogPanel state={state} viewer={viewer} onHoverRefs={r => setLogRefs(new Set(r))} onClose={() => { setShowHistory(false); setLogRefs(new Set()); }} />}

        {showcase && !myRespond && state.defs[showcase.defId] && (
          <div key={showcase.n} className="showcase">
            <div className="showcase-label">{state.players[showcase.player].name} {SHOW_LABEL[showcase.how]}{showcase.detail ? ` · ${showcase.detail}` : ''}</div>
            <CardView def={state.defs[showcase.defId]} size={260} />
          </div>
        )}

        {waitingFor !== null && <div className="ask ask--wait"><div className="ask-prompt">{state.players[waitingFor].name} réfléchit…</div></div>}
        {online?.notice && <div className="ask ask--wait"><div className="ask-prompt">{online.notice}</div></div>}

        {ask && myAsk && !needsPass && ask.kind !== 'cards' && (
          <div className="ask">
            <div className="ask-who">{state.players[ask.player].name} · {state.resolving!.ref.defId ? state.defs[state.resolving!.ref.defId]?.name : 'Effet'}</div>
            <div className="ask-prompt">{ask.prompt}</div>
            {ask.kind === 'target' && (() => {
              // Cibles hors du plateau visible (défausse, deck…) : affichées ici.
              const hidden = (ask.targets ?? []).filter(t => t.kind === 'card' && !!state.cards[t.uid] && !['board', 'mana', 'hand'].includes(state.cards[t.uid].zone)) as { kind: 'card'; uid: string }[];
              return (
                <>
                  <div className="ask-sub">{hidden.length ? 'Choisis une carte :' : 'Clique sur une cible en surbrillance.'}</div>
                  {hidden.length > 0 && <div className="ask-cards">{hidden.map(t => (
                    <button key={t.uid} onClick={() => choose(t)}><CardView def={defOf(state, t.uid)} size={110} /></button>
                  ))}</div>}
                </>
              );
            })()}
            {ask.kind === 'distribute' && (
              <div className="ask-sub">Clic sur une cible : +1 blessure · clic droit : −1. <b>{allocTotal} / {ask.amount}</b> réparties{(ask.maxTargets ?? 99) < 99 ? `, ${ask.maxTargets} cibles au plus` : ''}.</div>
            )}
            <div className="ask-buttons">
              <button className="btn btn-peek" onClick={e => { e.stopPropagation(); setPeek(true); }} title="Cacher cette fenêtre pour regarder le plateau (touche V)">👁 Voir le plateau</button>
              {ask.kind === 'distribute' && <>
                <button className="btn btn-primary" disabled={allocTotal !== ask.amount} onClick={() => choose({ alloc })}>Valider</button>
                <button className="btn" disabled={!allocTotal} onClick={() => setAlloc({})}>Tout retirer</button>
              </>}
              {ask.kind === 'option' && (ask.options ?? []).map((o, i) => (
                <button key={i} className="btn btn-primary" disabled={o.disabled} onClick={() => choose(i)}>{o.label}</button>
              ))}
              {ask.kind === 'confirm' && <>
                <button className="btn btn-primary" onClick={() => choose(true)}>Oui</button>
                <button className="btn" onClick={() => choose(false)}>Non</button>
              </>}
              {ask.optional && ask.kind !== 'confirm' && <button className="btn" onClick={() => choose(null)}>Passer</button>}
              {!online && <button className="btn btn-back" onClick={undo} title="Annule l’action en cours (la carte revient)">↶ Retour</button>}
            </div>
          </div>
        )}

        {aim && Math.hypot(aim.to.x - aim.from.x, aim.to.y - aim.from.y) > 30 && <AttackArrow from={aim.from} to={aim.to} />}
        {hits.map(h => (
          <div key={h.id} className={`hit${h.heal ? ' hit--heal' : ''}`} style={{ left: h.x, top: h.y }}>
            <span>{h.heal ? '+' : '−'}{h.amount}</span>
          </div>
        ))}

        {blocks.map(b => (
          <div key={b.id} className="block-fx" style={{ left: b.x, top: b.y }} title={b.why}>
            <div className="block-ring" />
            <div className="block-num">{b.to === 0 ? 'BLOQUÉ' : <><s>{b.from}</s> → {b.to}</>}</div>
            <div className="block-why">{b.why}</div>
          </div>
        ))}
        {playFx.map(f => (
          <div key={f.id} className="play-fx" style={{ left: f.x, top: f.y }}>
            {f.wave && <><div className="shockwave" /><div className="shockwave shockwave--2" /></>}
            {f.el && <ElementFx el={f.el} />}
          </div>
        ))}
        {banner && <div key={banner.key} className="turn-banner"><b>{banner.title}</b><span>{banner.sub}</span></div>}

        {peek && <button className="peek-back" onClick={e => { e.stopPropagation(); setPeek(false); }}>↩ Revenir au choix <kbd>V</kbd></button>}

        {toast && <div className="toast">{toast}</div>}
      </div>

      {/* Choix de cartes demandé par un effet */}
      {ask?.kind === 'cards' && myAsk && !needsPass && (
        <div className="overlay">
          <div className="dialog">
            <h2>{ask.prompt}</h2>
            <p className="dialog-hint">
              {state.players[ask.player].name} · {ask.min === ask.max ? `${ask.min} carte${(ask.max ?? 0) > 1 ? 's' : ''}` : `de ${ask.min ?? 0} à ${ask.max} cartes`} · {picked.length} choisie{picked.length > 1 ? 's' : ''}
            </p>
            <div className="dialog-cards">
              {(ask.cards ?? []).filter(uid => state.cards[uid]).map(uid => {
                const chosen = picked.includes(uid);
                return (
                  <button key={uid} style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', outline: chosen ? '4px solid #e8c25a' : 'none', borderRadius: 12 }}
                    {...bigProps(defOf(state, uid))}
                    onClick={() => setPicked(chosen ? picked.filter(u => u !== uid) : picked.length < (ask.max ?? Infinity) ? [...picked, uid] : ask.max === 1 ? [uid] : picked)}>
                    <CardView def={defOf(state, uid)} size={170} />
                  </button>
                );
              })}
            </div>
            <div className="dialog-buttons">
              <button className="btn btn-peek" onClick={e => { e.stopPropagation(); setPeek(true); }} title="Cacher cette fenêtre pour regarder le plateau (touche V)">👁 Voir le plateau</button>
              {!online && <button className="btn btn-back" onClick={undo} title="Annule l’action en cours (la carte revient)">↶ Retour</button>}
              {ask.optional && <button className="btn" onClick={() => choose(null)}>Passer</button>}
              <button className="btn btn-primary" disabled={picked.length < Math.max(ask.min ?? 0, ask.optional ? 1 : 0) || picked.length > (ask.max ?? Infinity)} onClick={() => choose(picked)}>{ask.optional && ask.max === 1 ? 'Jouer cette carte' : 'Valider'}</button>
            </div>
          </div>
        </div>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}

      {/* Interception : le défenseur décide */}
      {state.pending?.kind === 'intercept' && myIntercept && !needsPass && (
        <div className="overlay">
          <div className="dialog">
            <h2>{state.players[state.pending.defender].name} : intercepter ?</h2>
            <div className="intercept-attacker">
              {state.pending.attacker === HERO_ATTACKER
                ? heroDefOf(state, state.active) && <CardView def={heroDefOf(state, state.active)!} size={150} />
                : <CardView def={defOf(state, state.pending.attacker)} size={150} stats={statsOf(state.pending.attacker)} />}
              <div>
                <b>{state.pending.attacker === HERO_ATTACKER ? `Le Héros de ${state.players[state.active].name}` : defOf(state, state.pending.attacker).name}</b> attaque ton Héros
                {' '}avec <b>{state.pending.attacker === HERO_ATTACKER ? heroAttackOf(state, state.active) : attackOf(state, state.pending.attacker)} ATK</b>.
                <br />Une de tes cartes avec Interception peut s’engager pour prendre l’attaque à la place (et répliquer avec son ATK) :
              </div>
            </div>
            <div className="dialog-cards">
              {interceptorsOf(state, state.pending.defender).map(uid => (
                <button key={uid} className="link" style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer' }} {...bigProps(defOf(state, uid))} onClick={() => dispatch({ type: 'INTERCEPT', uid })}>
                  <CardView def={defOf(state, uid)} size={170} stats={statsOf(uid)} />
                </button>
              ))}
            </div>
            <div className="dialog-buttons">
              <button className="btn btn-peek" onClick={e => { e.stopPropagation(); setPeek(true); }} title="Cacher cette fenêtre pour regarder le plateau (touche V)">👁 Voir le plateau</button>
              <button className="btn" onClick={() => dispatch({ type: 'INTERCEPT', uid: null })}>Laisser passer</button>
            </div>
          </div>
        </div>
      )}

      {/* Mulligan */}
      {myMulligan && !needsPass && (
        <div className="overlay">
          <div className="dialog">
            <h2>Mulligan — {me.name}</h2>
            <p className="dialog-hint">Choisis jusqu’à {RULES.mulliganMax} cartes à changer. Tu en repioches autant, puis elles retournent dans le deck.</p>
            <div className="dialog-cards">
              {me.hand.map(uid => {
                const chosen = mulligan.includes(uid);
                return (
                  <button key={uid} style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', opacity: chosen ? .45 : 1, outline: chosen ? '4px solid #d9574a' : 'none', borderRadius: 12 }}
                    {...bigProps(defOf(state, uid))}
                    onClick={() => setMulligan(chosen ? mulligan.filter(u => u !== uid) : mulligan.length < RULES.mulliganMax ? [...mulligan, uid] : mulligan)}>
                    <CardView def={defOf(state, uid)} size={190} />
                  </button>
                );
              })}
            </div>
            <div className="dialog-buttons">
              <button className="btn btn-peek" onClick={e => { e.stopPropagation(); setPeek(true); }} title="Cacher cette fenêtre pour regarder le plateau (touche V)">👁 Voir le plateau</button>
              <button className="btn btn-primary" onClick={() => dispatch({ type: 'MULLIGAN', player: viewer, uids: mulligan })}>
                {mulligan.length ? `Changer ${mulligan.length} carte${mulligan.length > 1 ? 's' : ''}` : 'Garder ma main'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Écran « passe l'ordinateur » */}
      {needsPass && (
        <div className="overlay overlay--pass">
          <div className="pass">
            <p>{state.phase === 'mulligan' ? 'Mulligan' : reactor ? 'Réaction' : `Tour ${state.turn}`}</p>
            <h2>Au tour de {state.players[viewer].name}</h2>
            <button className="btn btn-primary" onClick={() => setRevealedFor(viewer)}>Je suis {state.players[viewer].name}</button>
          </div>
        </div>
      )}

      {/* Défausse */}
      {discardOf !== null && (
        <div className="overlay overlay--discard" onClick={() => { setDiscardOf(null); setBigCard(null); }}>
          <div className="dialog" onClick={e => e.stopPropagation()}>
            <h2>Défausse de {state.players[discardOf].name}</h2>
            <div className="dialog-cards">
              {state.players[discardOf].discard.length
                ? state.players[discardOf].discard.map(uid => (
                  <button key={uid} className="dialog-card" {...bigProps(defOf(state, uid))} onClick={() => setBigCard(b => (b?.id === defOf(state, uid).id ? null : defOf(state, uid)))}>
                    <CardView def={defOf(state, uid)} size={150} />
                  </button>
                ))
                : <p className="dialog-hint">La défausse est vide.</p>}
            </div>
            <button className="btn" onClick={() => { setDiscardOf(null); setBigCard(null); }}>Fermer</button>
          </div>
        </div>
      )}

      {bigCard && (myMulligan || discardOf !== null || myIntercept || (ask?.kind === 'cards' && myAsk)) && (
        <div className="dialog-zoom"><CardView def={bigCard} size={340} /></div>
      )}

      {/* Fin de partie */}
      {state.phase === 'over' && (
        <div className="overlay">
          <div className="dialog dialog--end">
            <h2>{state.winner === null ? 'Égalité' : `${state.players[state.winner].name} gagne !`}</h2>
            <p>{state.log[state.log.length - 1]?.text}</p>
            <div className="dialog-buttons">
              <button className="btn btn-peek" onClick={e => { e.stopPropagation(); setPeek(true); }} title="Cacher cette fenêtre pour regarder le plateau (touche V)">👁 Voir le plateau</button>
              {!online && <button className="btn" onClick={undo}>Annuler le dernier coup</button>}
              <button className="btn" onClick={onQuit}>Menu</button>
              {(!online || online.isHost) && <button className="btn btn-primary" onClick={onRematch}>Revanche</button>}
              {online && !online.isHost && <span className="dialog-hint">L’hôte peut relancer une revanche.</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Flèche d'attaque : une courbe de l'attaquant au curseur, terminée par une pointe. */
function AttackArrow({ from, to }: { from: Point; to: Point }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  // Point de contrôle décalé sur le côté : la flèche s'arrondit légèrement.
  const cx = from.x + dx / 2 - dy * 0.18;
  const cy = from.y + dy / 2 + dx * 0.18;
  const angle = Math.atan2(to.y - cy, to.x - cx);
  const head = 34;
  const back = { x: to.x - Math.cos(angle) * head * 0.8, y: to.y - Math.sin(angle) * head * 0.8 };
  const wing = (sign: number) => `${to.x - Math.cos(angle - sign * 0.5) * head},${to.y - Math.sin(angle - sign * 0.5) * head}`;
  return (
    <svg className="aim" width={STAGE_W} height={STAGE_H} viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}>
      <defs>
        <filter id="aimGlow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5" /></filter>
      </defs>
      <path d={`M${from.x},${from.y} Q${cx},${cy} ${back.x},${back.y}`} className="aim-glow" filter="url(#aimGlow)" />
      <path d={`M${from.x},${from.y} Q${cx},${cy} ${back.x},${back.y}`} className="aim-line" style={{ strokeDasharray: `${Math.max(8, len / 30)} 10` }} />
      <circle cx={from.x} cy={from.y} r={14} className="aim-origin" />
      <polygon points={`${to.x},${to.y} ${wing(1)} ${back.x},${back.y} ${wing(-1)}`} className="aim-head" />
    </svg>
  );
}

/** Petite animation d'élément (éclair, goutte, feu, voile d'ombre, vent, roche), dessinée en SVG. */
function ElementFx({ el }: { el: string }) {
  const n = [0, 1, 2, 3, 4, 5];
  if (el === 'foudre') return (
    <svg className="el-fx el-foudre" viewBox="-100 -100 200 200" width={260} height={260}>
      <circle r={60} className="el-flash" />
      {[-40, 0, 38].map((dx, i) => <path key={i} className="bolt" style={{ animationDelay: `${i * 90}ms` }} d={`M${dx},-95 l-14,48 h18 l-22,52 h16 l-26,60 l52,-72 h-18 l20,-44 h-16 z`} />)}
    </svg>
  );
  if (el === 'eau') return (
    <svg className="el-fx el-eau" viewBox="-100 -100 200 200" width={260} height={260}>
      {[0, 1, 2].map(i => <circle key={i} r={20} className="ripple" style={{ animationDelay: `${300 + i * 180}ms` }} />)}
      {n.map(i => <path key={i} className="drop" style={{ animationDelay: `${i * 70}ms`, transform: `translate(${(i - 2.5) * 26}px, -90px)` }} d="M0,-12 C6,-2 9,4 9,8 a9,9 0 0 1 -18,0 C-9,4 -6,-2 0,-12Z" />)}
    </svg>
  );
  if (el === 'feu') return (
    <svg className="el-fx el-feu" viewBox="-100 -100 200 200" width={260} height={260}>
      {n.map(i => <path key={i} className="flame" style={{ animationDelay: `${i * 80}ms`, transform: `translate(${(i - 2.5) * 22}px, 40px) scale(${1.4 - Math.abs(i - 2.5) * 0.25})` }} d="M0,-46 C10,-28 22,-18 22,0 a22,22 0 0 1 -44,0 C-22,-18 -6,-26 0,-46Z" />)}
    </svg>
  );
  if (el === 'ombre') return (
    <svg className="el-fx el-ombre" viewBox="-100 -100 200 200" width={300} height={300}>
      <defs><radialGradient id="veil"><stop offset="0" stopColor="#0b0710" stopOpacity=".95" /><stop offset=".6" stopColor="#2a1640" stopOpacity=".7" /><stop offset="1" stopColor="#2a1640" stopOpacity="0" /></radialGradient></defs>
      <circle r={95} fill="url(#veil)" className="veil" />
      {[0, 1, 2].map(i => <path key={i} className="wisp" style={{ animationDelay: `${i * 120}ms`, transform: `rotate(${i * 120}deg)` }} d="M0,0 C30,-20 40,-60 10,-90" />)}
    </svg>
  );
  if (el === 'vent') return (
    <svg className="el-fx el-vent" viewBox="-100 -100 200 200" width={280} height={280}>
      {[-40, -10, 20, 50].map((y, i) => <path key={i} className="gust" style={{ animationDelay: `${i * 90}ms` }} d={`M-90,${y} C-40,${y - 20} 0,${y + 20} 50,${y} a14,14 0 1 0 -10,-24`} />)}
    </svg>
  );
  if (el === 'terre') return (
    <svg className="el-fx el-terre" viewBox="-100 -100 200 200" width={260} height={260}>
      {n.map(i => <polygon key={i} className="rock" style={{ animationDelay: `${i * 60}ms`, ['--rx' as string]: `${(i - 2.5) * 34}px`, ['--rr' as string]: `${(i % 2 ? 1 : -1) * (40 + i * 20)}deg` } as React.CSSProperties} points="-14,-6 -4,-16 12,-12 16,4 4,16 -12,10" />)}
      <ellipse cx={0} cy={60} rx={70} ry={10} className="dust" />
    </svg>
  );
  return null;
}
