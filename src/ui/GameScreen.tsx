import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { Action, Answer, CardDef, GameState, PlayerIndex, Target } from '../engine/types';
import { HERO_ATTACKER } from '../engine/types';
import { KEYWORDS } from '../engine/keywords';
import {
  abilitiesOf, applyAction, attackOf, cannotAttackReason, cannotHeroPowerReason, cannotPlayReason, cannotTargetReason, cannotUltimateReason, cannotUseReason,
  costOf, defOf, healthOf, heroAttackOf, heroDefOf, heroPowerOf, interceptorsOf, isSummoningSick, manaAvailable, manaTotal, manualNote, other,
} from '../engine/game';
import { RULES } from '../engine/rules';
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
const ZOOM_SIZE = 300;
const HISTORY_LIMIT = 100;

/* Positions sur la scène (maquette validée) : [joueur du haut, joueur du bas]. */
const POS = {
  hero: [76, 812],
  row: [290, 630],
  spire: [96, 600],
  legs: [84, 842],
  legsTitle: [216, 820],
  pile: [150, 770],
} as const;

type DragFrom = 'hand' | 'board' | 'hero';
type Point = { x: number; y: number };
/** Blessure (ou soin) affichée par-dessus une carte ou un Héros. */
interface Hit { id: number; x: number; y: number; amount: number; heal: boolean }

/** Image vide : remplace l'aperçu du navigateur pendant un glisser d'attaque (la flèche suffit). */
const EMPTY_DRAG_IMAGE = typeof Image !== 'undefined' ? Object.assign(new Image(), { src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }) : null;
let hitCounter = 0;
type Hover = { def: CardDef; stats?: CardStats; note?: string } | null;

export function GameScreen({ initial, hotseat: localHotseat, onRematch, onQuit, online }: Props) {
  const [history, setHistory] = useState<GameState[]>([initial]);
  const state = online ? online.state : history[history.length - 1];
  const hotseat = online ? false : localHotseat;
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover>(null);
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
  // Flèche d'attaque (coordonnées de la scène 1920 × 1080).
  const [aim, setAim] = useState<{ from: Point; to: Point } | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [shaking, setShaking] = useState<Set<string>>(new Set());
  const stageRef = useRef<HTMLDivElement>(null);
  const rects = useRef<Map<string, Point>>(new Map());
  const prevState = useRef<GameState>(state);
  const toastTimer = useRef<number>(0);

  // Le joueur qui a la main est toujours en bas de l'écran.
  // Question d'un effet : c'est le joueur interrogé qui a la main.
  const ask = state.resolving?.ask ?? null;
  const viewer: PlayerIndex = online ? online.seat : state.phase === 'mulligan' ? state.mulliganPlayer : ask ? ask.player : reactor ? other(state.active) : state.active;
  // En ligne, chacun ne répond qu'à ce qui le concerne.
  const myAsk = !!ask && ask.player === viewer;
  const myMulligan = state.phase === 'mulligan' && state.mulliganPlayer === viewer;
  const myIntercept = !!state.pending && state.pending.defender === viewer;
  const waitingFor = online && state.phase !== 'over'
    ? (ask && !myAsk ? ask.player : state.phase === 'mulligan' && !myMulligan ? state.mulliganPlayer : state.pending && !myIntercept ? state.pending.defender : null)
    : null;
  const top = other(viewer);
  const needsPass = hotseat && state.phase !== 'over' && revealedFor !== viewer;
  const myTurn = viewer === state.active && !reactor && state.phase === 'playing';
  const canAct = !needsPass && state.phase === 'playing' && !state.pending && !ask;
  const targetKey = (t: Target) => (t.kind === 'hero' ? `h${t.player}` : t.uid);
  const askTargets = new Set(ask?.kind === 'target' && !needsPass && myAsk ? (ask.targets ?? []).map(targetKey) : []);
  const choose = (value: Answer) => { if (dispatch({ type: 'CHOOSE', answer: value })) setPicked([]); };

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
    if (!selected) { setAim(null); return; }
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
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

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
      card.zone === 'hand' && costOf(state, uid) !== defOf(state, uid).spire ? `Coût actuel : ${costOf(state, uid)} mana.` : '',
      manualNote(defOf(state, uid)) ? `Effet à appliquer à la main : ${manualNote(defOf(state, uid))}` : '',
    ].filter(Boolean).join(' ');
    setHover({ def: defOf(state, uid), stats: onBoard ? statsOf(uid) : undefined, note: notes || undefined });
  };
  const hoverProps = (uid: string) => ({ onMouseEnter: () => !drag && hoverCard(uid), onMouseLeave: () => setHover(null) });

  const openMenu = (e: ReactMouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  /* ---------- Attaques ---------- */

  const attack = (target: Target, attacker = selected) => {
    if (!attacker) return;
    const reason = cannotAttackReason(state, attacker) ?? cannotTargetReason(state, target);
    if (reason) return showToast(reason);
    if (dispatch({ type: 'ATTACK', attacker, target })) setSelected(null);
  };

  const select = (attacker: string, e?: ReactMouseEvent) => {
    if (!myTurn || !canAct) return;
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
    onDragEnd: () => { setDrag(null); setAim(null); },
  });

  const dropTarget = (accept: (d: { uid: string; from: DragFrom }) => boolean, onDrop: (uid: string) => void) => ({
    onDragOver: (e: ReactDragEvent) => {
      if (drag && accept(drag)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }
    },
    onDrop: (e: ReactDragEvent) => {
      if (!drag || !accept(drag)) return;
      e.preventDefault();
      e.stopPropagation();
      const { uid } = drag;
      setDrag(null);
      setAim(null);
      onDrop(uid);
    },
  });
  const isAttackDrag = (d: { from: DragFrom }) => d.from === 'board' || d.from === 'hero';

  /* ---------- Main ---------- */

  const clickHand = (uid: string) => {
    if (needsPass) return;
    if (askTargets.has(uid)) return choose({ kind: 'card', uid });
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

  /* ---------- Menus du clic droit (bac à sable) ---------- */

  const cardMenu = (e: ReactMouseEvent, uid: string) => {
    const card = state.cards[uid];
    const def = defOf(state, uid);
    const target: Target = { kind: 'card', uid };
    const adjust = (stat: 'damage' | 'attack' | 'health', delta: number) => dispatch({ type: 'ADJUST', target, stat, delta });
    const items: MenuItem[] = [{ label: def.name, header: true }];
    if (card.zone === 'board' || card.zone === 'mana') {
      const abilities = abilitiesOf(state, uid);
      for (const ab of abilities) items.push({ label: ab.label, action: () => dispatch({ type: 'ABILITY', uid, index: ab.index }), disabled: !!ab.reason, title: ab.reason ?? undefined });
      if (abilities.length) items.push({ separator: true });
    }
    if (card.zone === 'hand') {
      items.push(
        { label: `Jouer (${costOf(state, uid)} mana)`, action: () => dispatch({ type: 'PLAY_CARD', uid }), disabled: !!cannotPlayReason(state, uid), title: cannotPlayReason(state, uid) ?? undefined },
        { label: 'Poser sur le terrain sans payer', action: () => dispatch({ type: 'MOVE', uid, to: 'board' }) },
        { label: 'Défausser', action: () => dispatch({ type: 'MOVE', uid, to: 'discard' }), danger: true },
        { label: 'Remettre sur le deck', action: () => dispatch({ type: 'MOVE', uid, to: 'deck' }) },
      );
    } else if (card.zone === 'mana') {
      const ult = cannotUltimateReason(state, uid);
      items.push(
        { label: 'Jouer l’Ultime', action: () => dispatch({ type: 'ULTIMATE', uid }), disabled: !!ult, title: ult ?? undefined },
        { separator: true },
        { label: card.exhausted ? 'Redresser (rendre 1 mana)' : 'Engager (payer 1 mana)', action: () => dispatch({ type: 'TAP', target, mode: card.exhausted ? 'disengage' : 'engage' }) },
      );
    } else {
      const use = cannotUseReason(state, uid);
      items.push(
        { label: 'Utiliser son effet (s’engager)', action: () => dispatch({ type: 'TAP', target, mode: 'use' }), disabled: !!use, title: use ?? undefined },
        { label: card.exhausted ? 'Redresser (manuel)' : 'Engager (manuel)', action: () => dispatch({ type: 'TAP', target, mode: card.exhausted ? 'disengage' : 'engage' }) },
        { separator: true },
        { label: '1 blessure', action: () => adjust('damage', 1) },
        { label: 'Soigner 1', action: () => adjust('damage', -1), disabled: card.damage <= 0 },
        { label: 'ATK +1', action: () => adjust('attack', 1) },
        { label: 'ATK −1', action: () => adjust('attack', -1) },
        { label: 'PV +1', action: () => adjust('health', 1) },
        { separator: true },
        ...KEYWORDS.map(k => ({ label: `${card.keywords.includes(k) ? '✓ ' : ''}${k}`, action: () => dispatch({ type: 'KEYWORD', uid, keyword: k, on: !card.keywords.includes(k) }) })),
        { separator: true },
        { label: 'Renvoyer en main', action: () => dispatch({ type: 'MOVE', uid, to: 'hand' }) },
        { label: 'Défausser', action: () => dispatch({ type: 'MOVE', uid, to: 'discard' }), danger: true },
        { label: 'Remettre sur le deck', action: () => dispatch({ type: 'MOVE', uid, to: 'deck' }) },
      );
    }
    openMenu(e, items);
  };

  const heroMenu = (e: ReactMouseEvent, player: PlayerIndex) => {
    const p = state.players[player];
    const target: Target = { kind: 'hero', player };
    const adjust = (stat: 'damage' | 'spire' | 'shields' | 'heroAttack', delta: number) => dispatch({ type: 'ADJUST', target, stat, delta });
    openMenu(e, [
      { label: heroDefOf(state, player)?.name ?? p.name, header: true },
      { label: '1 blessure', action: () => adjust('damage', 1) },
      { label: '3 blessures', action: () => adjust('damage', 3) },
      { label: 'Soigner 1', action: () => adjust('damage', -1) },
      { label: 'Soigner 3', action: () => adjust('damage', -3) },
      { label: 'Bouclier +1', action: () => adjust('shields', 1) },
      { label: 'Bouclier −1', action: () => adjust('shields', -1), disabled: p.shields <= 0 },
      { label: 'ATK du Héros +1 (ce tour)', action: () => adjust('heroAttack', 1) },
      { label: 'ATK du Héros −1 (ce tour)', action: () => adjust('heroAttack', -1) },
      { separator: true },
      { label: 'Monter d’une Spire', action: () => adjust('spire', 1), disabled: p.spire >= RULES.spireMax },
      { label: 'Descendre d’une Spire', action: () => adjust('spire', -1), disabled: p.spire <= RULES.spireMin },
      { label: 'Piocher une carte', action: () => dispatch({ type: 'DRAW', player }) },
      { label: p.heroExhausted ? 'Redresser le Héros' : 'Engager le Héros', action: () => dispatch({ type: 'TAP', target, mode: p.heroExhausted ? 'disengage' : 'engage' }) },
      { separator: true },
      { label: 'Abandonner la partie', action: () => dispatch({ type: 'CONCEDE', player }), danger: true },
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
    const heroTargetable = !!selected && enemyOfActive && myTurn;
    const heroCanAttack = mine && myTurn && !cannotAttackReason(state, HERO_ATTACKER);
    const powerUsed = p.heroPowerTurn === state.turn;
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
          {Array.from({ length: RULES.spireMax - RULES.spireMin + 1 }, (_, i) => i + RULES.spireMin).map(i => (
            <div key={i} className={`spire-step${i < p.spire ? ' is-done' : ''}${i === p.spire ? ' is-now' : ''}${i === RULES.ultimateSpire ? ' is-ult' : ''}${p.lockedTier && p.lockedTier.until >= state.turn && p.lockedTier.level === i ? ' is-locked' : ''}`}
              title={p.lockedTier && p.lockedTier.until >= state.turn && p.lockedTier.level === i ? 'Spire verrouillée : à ce niveau, les effets « ➔ Spire » de ce joueur ne marchent pas.' : undefined}>
              {i === RULES.ultimateSpire ? `${i} ✦` : i}{p.lockedTier && p.lockedTier.until >= state.turn && p.lockedTier.level === i ? ' 🔒' : ''}
            </div>
          ))}
        </div>

        {/* Héros */}
        <div className="heroWrap" style={{ top: POS.hero[pos] }}>
          <div className="hero-name">{heroDef?.name ?? p.name}<br /><small style={{ fontSize: 13, opacity: .8 }}>{p.name}</small></div>
          <div
            data-hit={`h${player}`}
            className={`portrait${shaking.has(`h${player}`) ? ' is-hit' : ''}${p.heroExhausted ? ' is-tapped' : ''}${selected === HERO_ATTACKER && mine ? ' is-selected' : ''}${heroTargetable ? ' is-target' : ''}${askTargets.has(`h${player}`) ? ' is-choice' : ''}`}
            style={heroStyle}
            onClick={() => (askTargets.has(`h${player}`) ? choose({ kind: 'hero', player }) : mine ? select(HERO_ATTACKER) : heroTargetable && attack({ kind: 'hero', player }))}
            onContextMenu={e => heroMenu(e, player)}
            onMouseEnter={() => heroDef && !drag && setHover({ def: heroDef, note: `PV ${p.heroHealth} / ${p.heroMaxHealth}${p.shields ? ` · ${p.shields} bouclier${p.shields > 1 ? 's' : ''}` : ''}` })}
            onMouseLeave={() => setHover(null)}
            {...(mine ? dragSource(HERO_ATTACKER, 'hero', heroCanAttack && canAct) : dropTarget(d => isAttackDrag(d) && enemyOfActive, uid => attack({ kind: 'hero', player }, uid)))}
          >
            {!heroImage && <div className="portrait-noArt" />}
          </div>
          {p.shields > 0 && <div className="hero-shield" title="Boucliers">{p.shields}</div>}
          {heroAttackOf(state, player) > 0 && <div className="hero-atk" title="ATK du Héros">{heroAttackOf(state, player)}</div>}
          <div className="hero-hp" title="Points de vie">{p.heroHealth}</div>
          <button
            className="hero-power"
            disabled={!mine || !myTurn || !canAct || !!powerWhy}
            title={heroDef ? `Pouvoir : ${heroDef.text.replace(/<[^>]+>/g, '')}` : ''}
            onClick={() => dispatch({ type: 'HERO_POWER', player })}
            onMouseEnter={() => heroDef && setHover({ def: heroDef, note: powerUsed ? 'Pouvoir déjà utilisé ce tour-ci.' : power ? `Pouvoir (${power.cost} mana, une fois par tour) : ${power.label}.` : 'Pouvoir : effet à appliquer à la main (une fois par tour).' })}
            onMouseLeave={() => setHover(null)}
          >
            {powerUsed ? 'Pouvoir utilisé' : power ? `Pouvoir · ${power.cost}` : 'Pouvoir'}
          </button>
        </div>

        {/* Légendaires (mana) */}
        <div className="legs-title" style={{ top: POS.legsTitle[pos] }}>
          {mine ? 'Tes légendaires' : 'Légendaires adverses'} · mana {manaAvailable(state, player)}/{manaTotal(state, player)}
        </div>
        <div className="legs" style={{ top: POS.legs[pos] }}>
          {p.mana.map(uid => {
            const card = state.cards[uid];
            const ultReady = mine && !cannotUltimateReason(state, uid);
            return (
              <div key={uid} className={`leg${card.exhausted ? ' is-tapped' : ''}${ultReady ? ' is-ultimate' : ''}${askTargets.has(uid) ? ' is-choice' : ''}`}
                onClick={e => (askTargets.has(uid) ? choose({ kind: 'card', uid }) : cardMenu(e, uid))} onContextMenu={e => cardMenu(e, uid)} {...(card.flipped ? {} : hoverProps(uid))}>
                {card.flipped ? <CardBack size={LEG_SIZE} label="✦" /> : <CardView def={defOf(state, uid)} size={LEG_SIZE} />}
              </div>
            );
          })}
        </div>

        {/* Terrain */}
        <div
          className={`row${mine && drag?.from === 'hand' ? ' is-drop' : ''}`}
          style={{ top: POS.row[pos] }}
          {...(mine ? dropTarget(d => d.from === 'hand', uid => dispatch({ type: 'PLAY_CARD', uid })) : {})}
        >
          {slots.map((uid, i) => {
            if (!uid) return <div key={`empty${i}`} className="slot slot--empty" />;
            const card = state.cards[uid];
            const attackable = !!selected && !mine && myTurn && !cannotTargetReason(state, { kind: 'card', uid });
            const ready = mine && myTurn && canAct && !cannotAttackReason(state, uid);
            const cls = [
              'slot', card.exhausted && 'is-tapped', mine && isSummoningSick(state, uid) && !card.exhausted && 'is-sick',
              selected === uid && 'is-selected', attackable && 'is-attackable', ready && selected !== uid && 'is-ready', askTargets.has(uid) && 'is-choice', shaking.has(uid) && 'is-hit',
            ].filter(Boolean).join(' ');
            return (
              <div key={uid} className={cls} data-hit={uid}
                onClick={e => (askTargets.has(uid) ? choose({ kind: 'card', uid }) : mine ? select(uid, e) : attackable ? attack({ kind: 'card', uid }) : selected && showToast(cannotTargetReason(state, { kind: 'card', uid }) ?? ''))}
                onContextMenu={e => cardMenu(e, uid)}
                {...hoverProps(uid)}
                {...(mine ? dragSource(uid, 'board', ready) : dropTarget(d => isAttackDrag(d), att => attack({ kind: 'card', uid }, att)))}
              >
                <CardView def={defOf(state, uid)} size={BOARD_SIZE} stats={statsOf(uid)} />
              </div>
            );
          })}
        </div>

        {/* Deck et défausse */}
        <div className="pile" style={{ top: POS.pile[pos] }}>
          <div className="pile-stack" title="Deck" />
          <button onClick={() => setDiscardOf(player)}>Deck · {p.deck.length}<br />Défausse · {p.discard.length}</button>
        </div>
      </>
    );
  };

  const me = state.players[viewer];
  const handHidden = needsPass;
  const excess = me.hand.length - RULES.handLimit;
  const hint = state.pending || ask ? null
    : handDiscard ? `Main pleine : choisis ${excess} carte${excess > 1 ? 's' : ''} à défausser, puis « Fin du tour ».`
      : reactor ? 'Réaction : tu peux jouer une carte rapide avec ta mana restante.'
        : selected ? 'Choisis une cible : le Héros adverse ou une carte engagée.'
          : null;
  const handCards = me.hand;
  const spacing = Math.min(112, 760 / Math.max(1, handCards.length));
  const oppHand = state.players[top].hand.length;

  return (
    <div className="game" onClick={() => setMenu(null)}>
      <div className="stage" ref={stageRef} style={{ '--scale': scale } as CSSProperties}>
        <div className="table"><div className="mat"><div className="mat-mid" /></div></div>

        {/* Main adverse, face cachée */}
        <div className="opp-hand">
          {Array.from({ length: oppHand }, (_, i) => {
            const k = i - (oppHand - 1) / 2;
            return <div key={i} style={{ position: 'absolute', left: 209 + k * 58, transform: `rotate(${-k * 5}deg)`, transformOrigin: '50% -60%' }}><CardBack size={82} label="" /></div>;
          })}
        </div>

        {side(top, 0)}
        {side(viewer, 1)}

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
                {...(handHidden ? {} : hoverProps(uid))}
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
        <button className={`endTurn${myTurn && manaAvailable(state, viewer) === 0 ? ' is-done' : ''}`} disabled={!myTurn || !canAct} onClick={endTurn}>
          FIN<br />DU TOUR
        </button>
        <div className="turnInfo">TOUR {state.turn}<br />{state.players[state.active].name}</div>
        <div className="topBtns">
          {!online && <button onClick={undo} title="Annuler la dernière action (Ctrl+Z)">Annuler</button>}
          <button onClick={onQuit}>Quitter</button>
        </div>

        {hint && <div className="hint">{hint}</div>}

        {hover && !menu && (
          <div className="zoom">
            <CardView def={hover.def} size={ZOOM_SIZE} stats={hover.stats} />
            {hover.note && <div className="zoom-info">{hover.note}</div>}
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
              const hidden = (ask.targets ?? []).filter(t => t.kind === 'card' && !['board', 'mana', 'hand'].includes(state.cards[t.uid]?.zone ?? '')) as { kind: 'card'; uid: string }[];
              return (
                <>
                  <div className="ask-sub">{hidden.length ? 'Choisis une carte :' : 'Clique sur une cible en surbrillance.'}</div>
                  {hidden.length > 0 && <div className="ask-cards">{hidden.map(t => (
                    <button key={t.uid} onClick={() => choose(t)}><CardView def={defOf(state, t.uid)} size={110} /></button>
                  ))}</div>}
                </>
              );
            })()}
            <div className="ask-buttons">
              {ask.kind === 'option' && (ask.options ?? []).map((o, i) => (
                <button key={i} className="btn btn-primary" disabled={o.disabled} onClick={() => choose(i)}>{o.label}</button>
              ))}
              {ask.kind === 'confirm' && <>
                <button className="btn btn-primary" onClick={() => choose(true)}>Oui</button>
                <button className="btn" onClick={() => choose(false)}>Non</button>
              </>}
              {ask.optional && ask.kind !== 'confirm' && <button className="btn" onClick={() => choose(null)}>Passer</button>}
            </div>
          </div>
        )}

        {aim && Math.hypot(aim.to.x - aim.from.x, aim.to.y - aim.from.y) > 30 && <AttackArrow from={aim.from} to={aim.to} />}
        {hits.map(h => (
          <div key={h.id} className={`hit${h.heal ? ' hit--heal' : ''}`} style={{ left: h.x, top: h.y }}>
            <span>{h.heal ? '+' : '−'}{h.amount}</span>
          </div>
        ))}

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
              {(ask.cards ?? []).map(uid => {
                const chosen = picked.includes(uid);
                return (
                  <button key={uid} style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', outline: chosen ? '4px solid #e8c25a' : 'none', borderRadius: 12 }}
                    onClick={() => setPicked(chosen ? picked.filter(u => u !== uid) : picked.length < (ask.max ?? Infinity) ? [...picked, uid] : ask.max === 1 ? [uid] : picked)}>
                    <CardView def={defOf(state, uid)} size={170} />
                  </button>
                );
              })}
            </div>
            <div className="dialog-buttons">
              {ask.optional && <button className="btn" onClick={() => choose(null)}>Passer</button>}
              <button className="btn btn-primary" disabled={picked.length < (ask.min ?? 0) || picked.length > (ask.max ?? Infinity)} onClick={() => choose(picked)}>Valider</button>
            </div>
          </div>
        </div>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}

      {/* Interception : le défenseur décide */}
      {state.pending && myIntercept && !needsPass && (
        <div className="overlay">
          <div className="dialog">
            <h2>{state.players[state.pending.defender].name} : intercepter ?</h2>
            <p className="dialog-hint">
              {state.pending.attacker === HERO_ATTACKER ? `Le Héros de ${state.players[state.active].name}` : defOf(state, state.pending.attacker).name} attaque ton Héros.
              Une carte avec Interception peut s’engager pour prendre l’attaque (et répliquer).
            </p>
            <div className="dialog-cards">
              {interceptorsOf(state, state.pending.defender).map(uid => (
                <button key={uid} className="link" style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer' }} onClick={() => dispatch({ type: 'INTERCEPT', uid })}>
                  <CardView def={defOf(state, uid)} size={170} stats={statsOf(uid)} />
                </button>
              ))}
            </div>
            <div className="dialog-buttons">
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
                    onClick={() => setMulligan(chosen ? mulligan.filter(u => u !== uid) : mulligan.length < RULES.mulliganMax ? [...mulligan, uid] : mulligan)}>
                    <CardView def={defOf(state, uid)} size={190} />
                  </button>
                );
              })}
            </div>
            <div className="dialog-buttons">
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
        <div className="overlay" onClick={() => setDiscardOf(null)}>
          <div className="dialog" onClick={e => e.stopPropagation()}>
            <h2>Défausse de {state.players[discardOf].name}</h2>
            <div className="dialog-cards">
              {state.players[discardOf].discard.length
                ? state.players[discardOf].discard.map(uid => <div key={uid} onContextMenu={e => cardMenu(e, uid)}><CardView def={defOf(state, uid)} size={150} /></div>)
                : <p className="dialog-hint">La défausse est vide.</p>}
            </div>
            <button className="btn" onClick={() => setDiscardOf(null)}>Fermer</button>
          </div>
        </div>
      )}

      {/* Fin de partie */}
      {state.phase === 'over' && (
        <div className="overlay">
          <div className="dialog dialog--end">
            <h2>{state.winner === null ? 'Égalité' : `${state.players[state.winner].name} gagne !`}</h2>
            <p>{state.log[state.log.length - 1]?.text}</p>
            <div className="dialog-buttons">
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
