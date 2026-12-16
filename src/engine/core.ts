/* ==========================================================================
   Cœur du moteur : lecture de l'état et petites opérations (blessures,
   déplacements, Spire, mana…). Ces fonctions modifient l'état qu'on leur
   donne : elles ne servent que sur une copie (voir applyAction).
   Les effets des cartes s'y branchent par les « hooks » (voir effects.ts).
   ========================================================================== */

import type { Attacker, CardDef, CardInstance, EffectRef, GameState, LogEntry, LogKind, PlayerIndex, Target, Zone, PlayedEntry } from './types';
import { HERO_ATTACKER } from './types';
import { RULES, typeCategory, type Category } from './rules';
import { grantsHeroReach, isLegendDef, isWeapon, plainText } from './keywords';
import { shuffle } from './rng';

const ZONES = ['deck', 'hand', 'board', 'mana', 'discard', 'aside'] as const;

/* ---------- Branchements des effets de cartes ---------- */

export interface GameEvent {
  type: 'spireChanged' | 'died' | 'dealtDamage' | 'attacked' | 'played' | 'entered' | 'discarded' | 'killed' | 'targetedMana' | 'touchedSpire' | 'prevented' | 'heroDamaged'
    | 'engagedEnemy' | 'bounced' | 'turnStart' | 'fought' | 'sacrificed' | 'spireEffect' | 'intercepted';
  player: PlayerIndex;      // joueur concerné (qui change de Spire, propriétaire de la carte…)
  uid?: string;
  defId?: string;
  other?: string;           // autre carte (victime, cible…)
  amount?: number;
  byPlayer?: PlayerIndex;   // joueur à l'origine
}

export const hooks = {
  /** Bonus permanents (ex. Maniel en Spire paire). */
  staticBonus: (_s: GameState, _uid: string): { atk: number; hp: number; keywords: string[] } => ({ atk: 0, hp: 0, keywords: [] }),
  /** Coût réel d'une carte (réductions). */
  cost: (_s: GameState, uid: string): number => _s.defs[_s.cards[uid].defId].spire,
  /** Un événement s'est produit : ajoute les déclencheurs à la file. */
  onEvent: (_s: GameState, _e: GameEvent): void => undefined,
  /** Jamais sans mes lames : les jetons Dague ne prennent pas d'emplacement. */
  daggersFree: (_s: GameState, _p: PlayerIndex): boolean => false,
  /** Verrou de Spire venant d'une carte en jeu (Ts'lich du Verrou). */
  spireLock: (_s: GameState, _p: PlayerIndex): boolean => false,
  /** Combat mis en attente derrière les effets « Lorsque j'attaque ». */
  combat: (_s: GameState, _data: Record<string, unknown>): void => undefined,
};

export function emit(state: GameState, event: GameEvent) {
  hooks.onEvent(state, event);
}

/* ---------- Lecture ---------- */

export const other = (p: PlayerIndex): PlayerIndex => (p === 0 ? 1 : 0);
export const defOf = (state: GameState, uid: string): CardDef => state.defs[state.cards[uid].defId];
/** Catégorie d'une carte : une arme (Equipement Héroïque) est toujours un Objet. */
/** Catégorie d'une carte. Un Jeton de sous-type Objet (le jeton Dague) est un Objet. */
/** Catégorie d'une carte. Un Jeton Objet ou Dague (le jeton Dague, sans PV) est un Objet : il ne combat pas et ne subit pas de blessures. */
export const categoryOf = (def: CardDef): Category => (isWeapon(def) || (/jeton/i.test(def.type) && /objet|dague/i.test(def.subtype)) ? 'object' : typeCategory(def.type));
const hasStats = (def: CardDef) => def.attack > 0 || def.health > 0;

export function hasKeyword(state: GameState, uid: string, keyword: string): boolean {
  const card = state.cards[uid];
  if (!card) return false;
  return card.keywords.includes(keyword) || (card.zone === 'board' && hooks.staticBonus(state, uid).keywords.includes(keyword));
}

/** Carte qui combat : un Personnage, ou un Dessin Éternel qui a des ATK/PV. */
export function isAlly(state: GameState, uid: string): boolean {
  const card = state.cards[uid];
  const def = defOf(state, uid);
  return categoryOf(def) === 'ally' || (card.eternal && hasStats(def));
}

export function attackOf(state: GameState, uid: string): number {
  const card = state.cards[uid];
  const mods = card.mods.reduce((n, m) => n + (m.atk ?? 0), 0);
  const bonus = card.zone === 'board' ? hooks.staticBonus(state, uid).atk : 0;
  return Math.max(0, defOf(state, uid).attack + card.attackBonus + mods + bonus);
}

export function healthOf(state: GameState, uid: string): number {
  const card = state.cards[uid];
  const bonus = card.zone === 'board' ? hooks.staticBonus(state, uid).hp : 0;
  const mods = card.mods.reduce((n, m) => n + (m.hp ?? 0), 0);
  return defOf(state, uid).health + card.healthBonus + bonus + mods - card.damage;
}

export const weaponsOf = (state: GameState, player: PlayerIndex) => state.players[player].board.filter(uid => isWeapon(defOf(state, uid)));
export const heroDefOf = (state: GameState, player: PlayerIndex): CardDef | null => {
  const id = state.players[player].heroDefId;
  return id ? state.defs[id] : null;
};

/** ATK du Héros : sa carte + ses armes + les bonus jusqu'à la fin du tour. */
export function heroAttackOf(state: GameState, player: PlayerIndex): number {
  const p = state.players[player];
  const base = heroDefOf(state, player)?.attack ?? 0;
  // Héros Violet 2 : +3 ATK si toutes ses légendaires sont face cachée.
  const legends = p.mana.filter(uid => isLegendDef(defOf(state, uid)));
  const violet = heroDefOf(state, player)?.id === 'custom-1797175413413' && legends.length > 0 && legends.every(uid => state.cards[uid].flipped) ? 3 : 0;
  return Math.max(0, base + violet + p.heroAttackBonus + weaponsOf(state, player).reduce((n, uid) => n + attackOf(state, uid), 0));
}
export const heroHasReach = (state: GameState, player: PlayerIndex) =>
  weaponsOf(state, player).some(uid => grantsHeroReach(defOf(state, uid))) || state.players[player].heroNoRiposteTurn === state.turn;

/** Mana disponible : cartes de mana redressées + mana gagnée ce tour. */
export function manaAvailable(state: GameState, player: PlayerIndex): number {
  const p = state.players[player];
  const temp = p.tempManaTurn === state.turn ? p.tempMana : 0;
  return p.mana.filter(uid => !state.cards[uid].exhausted).length + temp;
}
/** Spire 6 avec une légendaire encore face visible : jouer un Ultime est la seule action possible. */
export const mustPlayUltimate = (state: GameState, player: PlayerIndex) => {
  const p = state.players[player];
  return state.phase === 'playing' && player === state.active && p.spire >= RULES.ultimateSpire && p.mana.some(u => !state.cards[u].flipped && isLegendDef(defOf(state, u)));
};
export const ULTIMATE_FIRST = `Spire ${RULES.ultimateSpire} : la seule action possible est de jouer un Ultime (tes légendaires brillent).`;
export const manaTotal = (state: GameState, player: PlayerIndex) => state.players[player].mana.length;
export const faceDownLegends = (state: GameState, player: PlayerIndex) => state.players[player].mana.filter(uid => state.cards[uid].flipped && isLegendDef(defOf(state, uid))).length;

/** Coût réel d'une carte (réductions, Héritage d'Ellundril). */
export function costOf(state: GameState, uid: string): number {
  const card = state.cards[uid];
  if (state.players[card.owner].freePlayTurn === state.turn) return 0;
  return Math.max(0, hooks.cost(state, uid));
}

/** Le Personnage vient d'arriver : il ne peut ni attaquer ni utiliser son effet ce tour-ci. */
export const isSummoningSick = (state: GameState, uid: string) =>
  RULES.summoningSickness && state.cards[uid].enteredOnTurn === state.turn && isAlly(state, uid) && !hasKeyword(state, uid, 'Fonceur');

export const isLowSpire = (spire: number) => spire <= 2;
export const isHighSpire = (spire: number) => spire >= 3;

/** Jusqu'au début du prochain tour du joueur (valeur de « until »). */
export const untilMyNextTurn = (state: GameState, player: PlayerIndex) => (state.active === player ? state.turn + 1 : state.turn);

/* ---------- Journal et fin de partie ---------- */

export function log(state: GameState, player: PlayerIndex | null, kind: LogKind, text: string, extra: Pick<LogEntry, 'refs' | 'blocked'> = {}) {
  const depth = state.logDepth ?? 0;
  state.log.push({ turn: state.turn, player, kind, text, ...(depth ? { depth } : {}), ...extra });
}

export function checkHeroes(state: GameState) {
  if (state.phase === 'over') return;
  const dead = state.players.filter(p => p.heroHealth <= 0);
  if (dead.length === 2) endGame(state, null, 'Les deux Héros tombent en même temps : égalité.');
  else if (dead.length === 1) endGame(state, other(dead[0].index), `Le Héros de ${dead[0].name} est vaincu.`);
}

export function endGame(state: GameState, winner: PlayerIndex | null, reason: string) {
  state.phase = 'over';
  state.pending = null;
  state.resolving = null;
  state.queue = [];
  state.winner = winner;
  log(state, winner, 'end', `${reason} ${winner === null ? '' : `${state.players[winner].name} remporte la partie !`}`.trim());
}

/* ---------- Déplacements ---------- */

export function newCardInstance(uid: string, defId: string, owner: PlayerIndex, zone: Zone): CardInstance {
  return {
    uid, defId, owner, zone, damage: 0, attackBonus: 0, healthBonus: 0, exhausted: false, enteredOnTurn: 0, keywords: [], eternal: false, flipped: false,
    mods: [], counters: 0, skipUntap: false, token: false, noAttackTurn: 0, untapAtEnd: false, onceTurn: 0, corrupted: null,
  };
}

export function resetCard(card: CardInstance) {
  Object.assign(card, { damage: 0, attackBonus: 0, healthBonus: 0, exhausted: false, keywords: [], eternal: false, mods: [], counters: 0, skipUntap: false, noAttackTurn: 0, untapAtEnd: false });
}

export function moveTo(state: GameState, card: CardInstance, zone: Zone) {
  const player = state.players[card.owner];
  for (const z of ZONES) {
    const i = player[z].indexOf(card.uid);
    if (i >= 0) player[z].splice(i, 1);
  }
  // Un jeton qui quitte le terrain disparaît.
  if (card.token && zone !== 'board') {
    delete state.cards[card.uid];
    return;
  }
  player[zone].push(card.uid);
  card.zone = zone;
}

/** Une carte arrive sur le terrain, redressée (ou engagée), avec ses mots-clés. */
export function enterBoard(state: GameState, card: CardInstance, keywords: string[], eternal: boolean, exhausted = false) {
  moveTo(state, card, 'board');
  Object.assign(card, { damage: 0, attackBonus: 0, healthBonus: 0, mods: [], keywords, eternal, enteredOnTurn: state.turn, exhausted });
  const p = state.players[card.owner];
  // Pas sur le côté Ts'lich : le prochain Personnage joué ce tour gagne Fonceur (et de l'ATK).
  if (p.nextCharBuff && p.nextCharBuff.turn === state.turn && categoryOf(defOf(state, card.uid)) === 'ally') {
    if (p.nextCharBuff.fonceur && !card.keywords.includes('Fonceur')) card.keywords.push('Fonceur');
    if (p.nextCharBuff.atk) card.mods.push({ atk: p.nextCharBuff.atk, until: state.turn });
    p.nextCharBuff = null;
  }
  emit(state, { type: 'entered', player: card.owner, uid: card.uid, defId: card.defId });
}

export function drawCards(state: GameState, player: PlayerIndex, count: number) {
  const p = state.players[player];
  for (let i = 0; i < count; i++) {
    // Main pleine (6 cartes) : on ne pioche pas, les cartes restent dans le deck.
    if (p.hand.length >= RULES.handLimit) {
      log(state, player, 'info', `Main pleine (${RULES.handLimit} cartes) : ${p.name} ne pioche pas${count - i > 1 ? ` ${count - i} cartes` : ''}.`);
      return;
    }
    if (!p.deck.length && RULES.reshuffleDiscardWhenEmpty && p.discard.length) {
      const [shuffled, next] = shuffle(p.discard, state.rng);
      state.rng = next;
      p.deck = shuffled;
      p.discard = [];
      for (const uid of p.deck) state.cards[uid].zone = 'deck';
      log(state, player, 'info', `Le deck de ${p.name} est vide : la défausse est mélangée pour former un nouveau deck.`);
    }
    const uid = p.deck.pop();
    if (!uid) return;
    state.cards[uid].zone = 'hand';
    p.hand.push(uid);
  }
}

/** Défausse une carte de la main ou du dessus du deck (déclenche « lorsque je suis défaussé »). */
export function discardCard(state: GameState, uid: string) {
  const card = state.cards[uid];
  if (!card) return;
  const from = card.zone;
  moveTo(state, card, 'discard');
  if (from === 'hand' || from === 'deck') emit(state, { type: 'discarded', player: card.owner, uid, defId: card.defId });
}

/** La carte quitte le terrain pour la défausse (détruite ou sacrifiée) : « à ma mort ». */
export function destroyCard(state: GameState, uid: string, byPlayer?: PlayerIndex) {
  const card = state.cards[uid];
  if (!card || card.zone !== 'board') return;
  const { owner, defId } = card;
  const name = defOf(state, uid).name;
  moveTo(state, card, 'discard');
  if (state.cards[uid]) resetCard(state.cards[uid]);
  log(state, owner, 'destroy', `${name} est détruit${isWeapon(state.defs[defId]) ? 'e (brisée)' : ''}.`);
  emit(state, { type: 'died', player: owner, uid, defId, byPlayer });
}

export function bounceCard(state: GameState, uid: string) {
  const card = state.cards[uid];
  if (!card || card.zone !== 'board') return;
  const name = defOf(state, uid).name;
  // Mot-clé Dague : « si je devais être remontée en main, sacrifiez-moi à la place ».
  if (/dague\s*\(/i.test(plainText(defOf(state, uid).text))) {
    const defId = card.defId;
    const owner = card.owner;
    log(state, owner, 'play', `${name} devait remonter en main : elle est sacrifiée à la place.`);
    destroyCard(state, uid, owner);
    state.players[owner].sacrificedTurn = state.turn;
    state.queue.push({ kind: 'trigger', player: owner, uid: null, defId, spire: state.players[owner].spire, event: 'sacrificed', data: { event: { type: 'sacrificed', player: owner } } });
    return;
  }
  state.players[card.owner].bouncedToHandTurn = state.turn;
  moveTo(state, card, 'hand');
  if (state.cards[uid]) resetCard(state.cards[uid]);
  log(state, card.owner, 'play', `${name} retourne dans la main de son propriétaire.`);
  emit(state, { type: 'bounced', player: card.owner, uid });
}

/* ---------- Blessures et soins ---------- */

export interface DamageOptions {
  /** Joueur qui inflige (pour les bonus « prochaine fois que vous infligez »). */
  by?: PlayerIndex;
  /** Carte source (Salim, Robin des Bois…). */
  source?: string | null;
  combat?: boolean;
  reason?: string;
  /** Bonus « prochaine fois » déjà compté par l'effet (blessures à tous). */
  noBonus?: boolean;
}

/** Inflige des blessures à une cible ; renvoie les blessures réellement infligées. */
export function dealDamage(state: GameState, target: Target, amount: number, opts: DamageOptions = {}): number {
  if (state.phase === 'over') return 0;
  let value = Math.max(0, amount);
  // Bonus « la prochaine fois que vous devriez infliger des blessures ce tour-ci ».
  if (opts.by !== undefined && value > 0 && !opts.noBonus) {
    const p = state.players[opts.by];
    if (p.damageBonusTurn === state.turn && p.damageBonus > 0) {
      value += p.damageBonus;
      p.damageBonus = 0;
    }
  }
  const owner = target.kind === 'hero' ? target.player : state.cards[target.uid]?.owner;
  if (owner === undefined) return 0;
  const initial = value;
  const why: string[] = [];
  if (target.kind === 'card') {
    if (opts.combat && value > 0 && hasKeyword(state, target.uid, 'Immunité au combat')) { value = 0; why.push('Immunité au combat'); }
    if (value > 0 && hasKeyword(state, target.uid, 'Robuste')) { value -= 1; why.push('Robuste −1'); }
  }
  // Prévention du joueur visé (Mur d'eau, Blindage…).
  const op = state.players[owner];
  // Alarme de Merwyn : ni le Héros ni ses personnages ne subissent de blessures.
  if (value > 0 && (op.immuneUntil ?? 0) >= state.turn) {
    why.push('Alarme de Merwyn');
    value = 0;
  }
  if (value > 0 && op.prevent > 0 && op.preventUntil >= state.turn) {
    // Héritage de Merwyn : 1 blessure de plus prévenue si elles viennent d'un Dessin.
    const fromDrawing = !!opts.source && !!state.cards[opts.source] && categoryOf(defOf(state, opts.source)) === 'drawing';
    const bonus = fromDrawing && op.preventDrawingBonus?.turn === state.turn ? op.preventDrawingBonus.amount : 0;
    const prevented = Math.min(op.prevent + bonus, value);
    const all = prevented >= value;
    op.prevent = Math.max(0, op.prevent - Math.max(0, prevented - bonus));
    value -= prevented;
    // Une prévention couvre une seule instance de blessures : le reste disparaît
    // (sauf Forteresse imprenable, active jusqu'au prochain tour de son joueur).
    if (!op.fortress) op.prevent = 0;
    // Aide des rêveurs d'Ondiane : c'est la cible de CES blessures prévenues qui ne descend pas sous 1 PV.
    if ((op.minOneTurn ?? 0) === state.turn && !op.minOneKey) op.minOneKey = target.kind === 'hero' ? `h${target.player}` : target.uid;
    // Blocage précis : exactement 2 blessures prévenues → son effet de Spire impaire.
    if (all && op.blocage && op.blocage.turn === state.turn) {
      state.queue.push({ kind: 'trigger', player: owner, uid: null, defId: op.blocage.defId, spire: op.spire, event: 'prevented', data: { event: { type: 'prevented', player: owner } } });
      op.blocage = null;
    }
    why.push(`prévention −${prevented}`);
  }
  const reason = opts.reason ?? 'Blessures';
  const tKey = target.kind === 'hero' ? `h${target.player}` : target.uid;
  const tName = target.kind === 'hero' ? `Héros de ${op.name}` : defOf(state, target.uid).name;
  if (target.kind === 'hero') {
    const absorbed = Math.min(op.shields, value);
    op.shields -= absorbed;
    const rest = value - absorbed;
    if (absorbed) why.push(`bouclier −${absorbed}`);
    const before = op.heroHealth;
    op.heroHealth -= rest;
    if ((op.minOneTurn ?? 0) === state.turn && op.minOneKey === `h${target.player}` && op.heroHealth < 1) op.heroHealth = 1; // Aide des rêveurs
    if (rest > 0) emit(state, { type: 'heroDamaged', player: owner, amount: rest, uid: opts.source ?? undefined });
    logDamage(state, owner, reason, tName, tKey, initial, rest, why, `${before} → ${op.heroHealth} PV`, opts.source);
    checkHeroes(state);
  } else {
    const before = healthOf(state, target.uid);
    state.cards[target.uid].damage += value;
    if ((op.minOneTurn ?? 0) === state.turn && op.minOneKey === target.uid && healthOf(state, target.uid) < 1) state.cards[target.uid].damage -= 1 - healthOf(state, target.uid);
    logDamage(state, owner, reason, tName, tKey, initial, value, why, `${before} → ${Math.max(0, healthOf(state, target.uid))} PV`, opts.source);
  }
  if (value > 0 && opts.source) emit(state, { type: 'dealtDamage', player: opts.by ?? owner, uid: opts.source, amount: value, other: target.kind === 'card' ? target.uid : undefined });
  return value;
}

/** Ligne de journal d'une instance de blessures : prévue → subie, avec les raisons de la réduction. */
function logDamage(state: GameState, owner: PlayerIndex, reason: string, tName: string, tKey: string, initial: number, final: number, why: string[], hp: string, source?: string | null) {
  const n = (v: number) => `${v} blessure${v > 1 ? 's' : ''}`;
  const reduced = why.length && final < initial;
  const text = reduced
    ? `${reason} → ${tName} : ${n(initial)} prévues, ${final ? n(final) + ' subie' + (final > 1 ? 's' : '') : 'tout est bloqué'} (${why.join(', ')}) · ${hp}`
    : `${reason} → ${tName} : ${n(final)} · ${hp}`;
  const refs = [tKey, ...(source ? [source] : [])];
  log(state, owner, 'damage', text, reduced ? { refs, blocked: { target: tKey, from: initial, to: final, why: why.join(', ') } } : { refs });
}

/** Note une carte jouée ou utilisée (historique et mise en avant à l'écran). */
export function recordPlayed(state: GameState, player: PlayerIndex, defId: string | null, how: PlayedEntry['how'], detail?: string) {
  if (!defId) return;
  const played = state.played ?? [];
  state.played = [...played.slice(-59), { n: (played[played.length - 1]?.n ?? 0) + 1, player, defId, turn: state.turn, how, detail }];
}

export function healHero(state: GameState, player: PlayerIndex, amount: number) {
  const p = state.players[player];
  if (p.noHealTurn === state.turn) return log(state, player, 'info', `${p.name} ne peut pas gagner de PV ce tour-ci.`);
  // Pas de soin au-delà des PV de départ.
  const gained = Math.max(0, Math.min(amount, p.heroMaxHealth - p.heroHealth));
  p.heroHealth += gained;
  log(state, player, 'play', gained ? `${p.name} gagne ${gained} PV (${p.heroHealth}).` : `${p.name} a déjà tous ses PV.`);
  // Artis Valpierre : ce soin profite aussi aux personnages (+PV jusqu'à la fin du tour).
  if (p.artisTurn === state.turn && amount > 0) {
    p.artisTurn = 0;
    for (const uid of p.board) if (isAlly(state, uid)) state.cards[uid].mods.push({ atk: 0, hp: amount, until: state.turn });
    log(state, player, 'play', `Artis Valpierre : tes personnages gagnent ${amount} PV jusqu’à la fin du tour.`);
  }
}

/** Les Personnages sans PV restants et les armes sans durabilité partent à la défausse. */
export function checkDeaths(state: GameState, killer?: { attacker: Attacker; player: PlayerIndex; defender?: string }) {
  for (const p of state.players) {
    for (const uid of p.board.slice()) {
      if (!state.cards[uid]) continue;
      const weapon = isWeapon(defOf(state, uid));
      if ((isAlly(state, uid) || weapon) && healthOf(state, uid) <= 0) {
        const survived = killer && killer.attacker !== HERO_ATTACKER && killer.attacker !== uid && state.cards[killer.attacker]?.zone === 'board' && healthOf(state, killer.attacker) > 0;
        destroyCard(state, uid, killer?.player);
        if (killer && killer.attacker !== uid) emit(state, { type: 'killed', player: killer.player, uid: killer.attacker === HERO_ATTACKER ? undefined : killer.attacker, other: uid, amount: survived ? 1 : 0 });
        // Riposte : le défenseur a tué l'attaquant (Robin des Bois, Maniel…).
        else if (killer && killer.attacker === uid && killer.defender && state.cards[killer.defender]?.zone === 'board') {
          const d = killer.defender;
          emit(state, { type: 'killed', player: state.cards[d].owner, uid: d, other: uid, amount: healthOf(state, d) > 0 ? 1 : 0 });
        }
      }
    }
  }
}

/* ---------- Spire et mana ---------- */

export const clampSpire = (value: number) => Math.max(RULES.spireMin, Math.min(RULES.spireMax, value));
export const spireLocked = (state: GameState) => state.players.some(p => p.spireLockUntil >= state.turn);
/** Ce joueur ne peut pas bouger dans les Spires (Verrou dans les Spires, ou Ts'lich du Verrou adverse en jeu). */
export const spireLockedFor = (state: GameState, player: PlayerIndex) => spireLocked(state) || hooks.spireLock(state, player);

/** Change la Spire d'un joueur (bloqué par le Verrou dans les Spires). Renvoie le déplacement réel. */
export function changeSpire(state: GameState, player: PlayerIndex, delta: number, reason = 'effet'): number {
  const p = state.players[player];
  if (spireLockedFor(state, player)) {
    log(state, player, 'spire', `Verrou dans les Spires : ${p.name} ne peut pas changer de Spire.`);
    return 0;
  }
  // Compteurs Verrou : chaque montée de Spire en retire un à la place.
  while (delta > 0 && (p.verrou ?? 0) > 0) {
    p.verrou! -= 1;
    delta -= 1;
    log(state, player, 'spire', `${p.name} devait monter d’une Spire : un compteur Verrou est retiré à la place (reste ${p.verrou}).`);
  }
  const before = p.spire;
  p.spire = clampSpire(p.spire + delta);
  const moved = p.spire - before;
  if (moved) {
    log(state, player, 'spire', `${p.name} : Spire ${before} → ${p.spire} (${reason}).`);
    emit(state, { type: 'spireChanged', player, amount: moved });
  }
  return moved;
}

export const setSpire = (state: GameState, player: PlayerIndex, value: number, reason = 'effet') => changeSpire(state, player, clampSpire(value) - state.players[player].spire, reason);

/** Paie un coût : la mana gagnée ce tour d'abord, puis les cartes de mana (les non corrompues d'abord). */
export function payMana(state: GameState, player: PlayerIndex, amount: number) {
  const p = state.players[player];
  let left = amount;
  if (p.tempManaTurn === state.turn && p.tempMana > 0) {
    const used = Math.min(p.tempMana, left);
    p.tempMana -= used;
    left -= used;
  }
  const order = [...p.mana].sort((a, b) => Number(!!state.cards[a].corrupted) - Number(!!state.cards[b].corrupted));
  for (const uid of order) {
    if (left <= 0) break;
    const card = state.cards[uid];
    if (card.exhausted) continue;
    card.exhausted = true;
    left--;
    if (card.corrupted && card.corrupted.until >= state.turn) {
      dealDamage(state, { kind: 'hero', player }, 2, { reason: 'Corruption silencieuse' });
    }
  }
}

export function gainTempMana(state: GameState, player: PlayerIndex, amount: number) {
  const p = state.players[player];
  if (p.tempManaTurn !== state.turn) {
    p.tempMana = 0;
    p.tempManaTurn = state.turn;
  }
  p.tempMana += amount;
  log(state, player, 'play', `${p.name} gagne ${amount} volonté jusqu’à la fin du tour.`);
}

/* ---------- Jetons ---------- */

/** Crée un jeton (ou une copie) sur le terrain d'un joueur ; renvoie son uid, ou null si le terrain est plein. */
/** Emplacements utilisés sur le terrain (les jetons Dague ne comptent pas avec Jamais sans mes lames). */
export function boardUsed(state: GameState, player: PlayerIndex): number {
  const free = hooks.daggersFree(state, player);
  return state.players[player].board.filter(uid => !(free && state.cards[uid]?.token && /dague/i.test(defOf(state, uid).subtype))).length;
}

export function createToken(state: GameState, player: PlayerIndex, def: CardDef, keywords: string[] = []): string | null {
  const p = state.players[player];
  const freeDagger = /dague/i.test(def.subtype) && /jeton/i.test(def.type) && hooks.daggersFree(state, player);
  if (!freeDagger && boardUsed(state, player) >= RULES.boardSlots) {
    log(state, player, 'info', `Terrain plein : ${def.name} n’est pas créé.`);
    return null;
  }
  const defId = `p${player}:token:${def.id}`;
  state.defs[defId] = def;
  // Numéro tiré de l'état (pas d'une variable globale) : un effet rejoué recrée les mêmes jetons.
  let uid: string;
  do uid = `t${state.tokenSeq = (state.tokenSeq ?? 0) + 1}`; while (state.cards[uid]);
  state.cards[uid] = { ...newCardInstance(uid, defId, player, 'board'), token: true };
  enterBoard(state, state.cards[uid], keywords, false, false);
  log(state, player, 'play', `${p.name} crée ${def.name}.`);
  return uid;
}

export const refDef = (state: GameState, ref: EffectRef): CardDef | null => (ref.defId ? state.defs[ref.defId] ?? null : null);
