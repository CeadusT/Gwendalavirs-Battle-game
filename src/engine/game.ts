/* ==========================================================================
   Moteur de jeu : création d'une partie et application des actions.
   applyAction() ne modifie jamais l'état reçu : il en renvoie une copie.
   ========================================================================== */

import type { Action, ActionResult, Attacker, CardDef, CardInstance, DeckList, GameState, LogKind, PlayerIndex, PlayerState, Target, Zone } from './types';
import { HERO_ATTACKER } from './types';
import { HERO_TYPE, RULES, typeCategory, type Category } from './rules';
import { activeText, arrivesExhausted, cardKeywords, grantsHeroReach, isLegendDef, isQuick, isWeapon } from './keywords';
import { shuffle } from './rng';

const ZONES = ['deck', 'hand', 'board', 'mana', 'discard', 'aside'] as const;

/* ---------- Lecture de l'état ---------- */

export const other = (p: PlayerIndex): PlayerIndex => (p === 0 ? 1 : 0);
export const defOf = (state: GameState, uid: string): CardDef => state.defs[state.cards[uid].defId];
/** Catégorie d'une carte : une arme (Equipement Héroïque) est toujours un Objet. */
export const categoryOf = (def: CardDef): Category => (isWeapon(def) ? 'object' : typeCategory(def.type));
const hasStats = (def: CardDef) => def.attack > 0 || def.health > 0;
export const hasKeyword = (state: GameState, uid: string, keyword: string) => state.cards[uid]?.keywords.includes(keyword) ?? false;

/** Carte qui combat : un Personnage, ou un Dessin Éternel qui a des ATK/PV. */
export function isAlly(state: GameState, uid: string): boolean {
  const card = state.cards[uid];
  const def = defOf(state, uid);
  return categoryOf(def) === 'ally' || (card.eternal && hasStats(def));
}

export function attackOf(state: GameState, uid: string): number {
  return Math.max(0, defOf(state, uid).attack + state.cards[uid].attackBonus);
}

export function healthOf(state: GameState, uid: string): number {
  const card = state.cards[uid];
  return defOf(state, uid).health + card.healthBonus - card.damage;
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
  return Math.max(0, base + p.heroAttackBonus + weaponsOf(state, player).reduce((n, uid) => n + attackOf(state, uid), 0));
}
export const heroHasReach = (state: GameState, player: PlayerIndex) => weaponsOf(state, player).some(uid => grantsHeroReach(defOf(state, uid)));

/** Mana disponible : cartes de mana redressées (face cachée comprises, elles restent de la mana). */
export const manaAvailable = (state: GameState, player: PlayerIndex) => state.players[player].mana.filter(uid => !state.cards[uid].exhausted).length;
export const manaTotal = (state: GameState, player: PlayerIndex) => state.players[player].mana.length;

/** Le Personnage vient d'arriver : il ne peut ni attaquer ni utiliser son effet ce tour-ci. */
export const isSummoningSick = (state: GameState, uid: string) =>
  RULES.summoningSickness && state.cards[uid].enteredOnTurn === state.turn && isAlly(state, uid) && !hasKeyword(state, uid, 'Fonceur');

/** Pourquoi une carte ne peut pas être jouée (null = elle peut l'être). */
export function cannotPlayReason(state: GameState, uid: string): string | null {
  const card = state.cards[uid];
  if (!card) return 'Carte introuvable.';
  if (state.phase !== 'playing') return state.phase === 'mulligan' ? 'Termine d’abord le mulligan.' : 'La partie est terminée.';
  if (card.zone !== 'hand') return "Cette carte n'est pas dans ta main.";
  const def = defOf(state, uid);
  if (card.owner !== state.active && !isQuick(def)) return "Ce n'est pas ton tour (seules les cartes rapides se jouent pendant le tour adverse).";
  const player = state.players[card.owner];
  const keywords = cardKeywords(def, player.spire);
  const permanent = categoryOf(def) !== 'drawing' || keywords.includes('Éternel');
  if (permanent && player.board.length >= RULES.boardSlots) return `Ton terrain est plein (${RULES.boardSlots} emplacements).`;
  if (permanent && def.unique && player.board.some(u => state.cards[u].defId === card.defId)) return `${def.name} est unique : un exemplaire est déjà sur le terrain.`;
  if (def.spire > manaAvailable(state, card.owner)) return `Pas assez de mana : il faut ${def.spire}, il t’en reste ${manaAvailable(state, card.owner)}.`;
  return null;
}

/** Pourquoi une carte du terrain (ou le Héros, attacker = 'hero') ne peut pas attaquer. */
export function cannotAttackReason(state: GameState, attacker: Attacker): string | null {
  if (state.phase !== 'playing') return 'La partie est terminée.';
  if (state.pending) return 'Une interception est en attente.';
  if (attacker === HERO_ATTACKER) {
    if (heroAttackOf(state, state.active) <= 0) return "Ton Héros n'a pas d'ATK.";
    if (state.players[state.active].heroExhausted) return 'Ton Héros est engagé.';
    return null;
  }
  const card = state.cards[attacker];
  if (!card || card.zone !== 'board') return "Cette carte n'est pas sur le terrain.";
  if (card.owner !== state.active) return "Ce n'est pas ton tour.";
  if (!isAlly(state, attacker)) return 'Seuls les Personnages peuvent attaquer.';
  if (attackOf(state, attacker) <= 0) return "Ce Personnage n'a pas d'attaque.";
  if (card.exhausted) return 'Cette carte est engagée.';
  if (isSummoningSick(state, attacker)) return 'Il vient d’arriver : il pourra attaquer au prochain tour.';
  return null;
}

/** Pourquoi cette cible ne peut pas être attaquée (null = elle peut). */
export function cannotTargetReason(state: GameState, target: Target): string | null {
  const enemy = other(state.active);
  if (target.kind === 'hero') return target.player === enemy ? null : 'Tu ne peux attaquer que le Héros adverse.';
  const card = state.cards[target.uid];
  if (!card || card.zone !== 'board' || card.owner !== enemy) return 'Cible invalide.';
  if (!isAlly(state, target.uid)) return 'Seuls les Personnages peuvent être attaqués.';
  if (!card.exhausted) return 'Cette carte est redressée : on ne peut attaquer que les cartes engagées.';
  return null;
}

/** Cartes du défenseur qui peuvent intercepter une attaque visant son Héros. */
export const interceptorsOf = (state: GameState, player: PlayerIndex) =>
  state.players[player].board.filter(uid => hasKeyword(state, uid, 'Interception') && !state.cards[uid].exhausted && isAlly(state, uid));

/** La cible réplique-t-elle ? (avec de l'attaque, et pas contre Portée) */
export function canRiposte(state: GameState, defender: string, attacker: Attacker): boolean {
  if (!isAlly(state, defender) || attackOf(state, defender) <= 0) return false;
  if (attacker === HERO_ATTACKER) return !heroHasReach(state, state.active);
  return !hasKeyword(state, attacker, 'Portée');
}

export function cannotUseReason(state: GameState, uid: string): string | null {
  const card = state.cards[uid];
  if (!card || card.zone !== 'board') return "Cette carte n'est pas sur le terrain.";
  if (card.exhausted) return 'Cette carte est déjà engagée.';
  if (isSummoningSick(state, uid)) return 'Il vient d’arriver : il pourra utiliser son effet au prochain tour.';
  return null;
}

export function cannotUltimateReason(state: GameState, uid: string): string | null {
  const card = state.cards[uid];
  if (state.phase !== 'playing') return 'La partie n’est pas en cours.';
  if (!card || card.zone !== 'mana') return 'Seules les légendaires de la zone de mana se jouent en Ultime.';
  if (card.owner !== state.active) return "Ce n'est pas ton tour.";
  if (card.flipped) return 'Cet Ultime a déjà été joué.';
  if (!isLegendDef(defOf(state, uid))) return 'Cette carte de mana n’a pas d’Ultime.';
  const spire = state.players[card.owner].spire;
  if (spire < RULES.ultimateSpire) return `L’Ultime se joue à la Spire ${RULES.ultimateSpire} (tu es à ${spire}).`;
  return null;
}

/* ---------- Création d'une partie ---------- */

export interface NewGameOptions {
  decks: [DeckList, DeckList];
  names: [string, string];
  seed: number;
  firstPlayer?: PlayerIndex;
}

/** Carte de mana de remplacement quand un deck a moins de 3 légendaires. */
const MANA_PLACEHOLDER: CardDef = {
  id: 'mana', name: 'Mana', type: 'Mana', subtype: '', color: 'Gris', rarity: 'Commun', set: '', spire: 0, text: 'Carte de mana (pas d’Ultime).',
  attack: 0, health: 0, showAttack: false, showHealth: false, showSpire: false, fullArt: false, unique: false, reaction: null,
};

export function createGame({ decks, names, seed, firstPlayer = 0 }: NewGameOptions): GameState {
  const defs: Record<string, CardDef> = {};
  const cards: Record<string, CardInstance> = {};
  let rng = seed >>> 0;
  let counter = 0;
  const newCard = (defId: string, owner: PlayerIndex, zone: Zone): string => {
    const uid = `c${++counter}`;
    cards[uid] = { uid, defId, owner, zone, damage: 0, attackBonus: 0, healthBonus: 0, exhausted: false, enteredOnTurn: 0, keywords: [], eternal: false, flipped: false };
    return uid;
  };

  const players = decks.map((deck, index): PlayerState => {
    const owner = index as PlayerIndex;
    // Définitions préfixées par le joueur : deux decks peuvent contenir des cartes
    // de même id mais de contenu différent (versions modifiées).
    const register = (def: CardDef) => {
      const key = `p${owner}:${def.id}`;
      defs[key] = def;
      return key;
    };
    const deckUids: string[] = [];
    const mana: string[] = [];
    for (const { card, quantity } of deck.cards) {
      if (card.type === HERO_TYPE) continue;
      const defId = register(card);
      for (let i = 0; i < quantity; i++) {
        // Les légendaires sont la mana du joueur (3 au maximum, les autres restent dans le deck).
        if (isLegendDef(card) && mana.length < RULES.manaCards) mana.push(newCard(defId, owner, 'mana'));
        else deckUids.push(newCard(defId, owner, 'deck'));
      }
    }
    while (mana.length < RULES.manaCards) mana.push(newCard(register(MANA_PLACEHOLDER), owner, 'mana'));
    const [shuffled, next] = shuffle(deckUids, rng);
    rng = next;
    const heroDefId = deck.hero ? register(deck.hero) : null;
    const heroHealth = deck.hero?.health || RULES.defaultHeroHealth;
    const order = owner === firstPlayer ? 0 : 1;
    return {
      index: owner, name: names[index], heroDefId, heroHealth, heroMaxHealth: heroHealth,
      heroExhausted: false, heroAttackBonus: 0, shields: 0, heroPowerTurn: 0,
      spire: RULES.startingSpire[order], turnsPlayed: 0, mulliganDone: false,
      deck: shuffled, hand: [], board: [], mana, discard: [], aside: [],
    };
  }) as [PlayerState, PlayerState];

  const state: GameState = {
    turn: 0, active: firstPlayer, firstPlayer, phase: 'mulligan', mulliganPlayer: firstPlayer, pending: null, winner: null,
    players, cards, defs, rng, log: [],
  };
  log(state, null, 'info', `La partie commence. ${players[firstPlayer].name} joue en premier.`);
  drawCards(state, firstPlayer, RULES.startingHand[0]);
  drawCards(state, other(firstPlayer), RULES.startingHand[1]);
  return state;
}

/* ---------- Actions ---------- */

export function applyAction(previous: GameState, action: Action): ActionResult {
  const sandbox = ['ADJUST', 'MOVE', 'KEYWORD', 'TAP', 'DRAW'].includes(action.type);
  if (previous.phase === 'over' && !sandbox) return { state: previous, error: 'La partie est terminée.' };
  if (previous.phase === 'mulligan' && action.type !== 'MULLIGAN' && action.type !== 'CONCEDE') return { state: previous, error: 'Termine d’abord le mulligan.' };
  const state = structuredClone(previous);
  const fail = (error: string): ActionResult => ({ state: previous, error });

  switch (action.type) {
    case 'MULLIGAN': {
      if (state.phase !== 'mulligan' || action.player !== state.mulliganPlayer) return fail("Ce n'est pas à ce joueur de faire son mulligan.");
      const p = state.players[action.player];
      const uids = [...new Set(action.uids)];
      if (uids.length > RULES.mulliganMax) return fail(`Tu peux changer ${RULES.mulliganMax} cartes au maximum.`);
      if (uids.some(u => !p.hand.includes(u))) return fail('Les cartes changées doivent venir de ta main.');
      for (const u of uids) moveTo(state, state.cards[u], 'aside');
      drawCards(state, action.player, uids.length);
      // Les cartes écartées sont remélangées dans le deck.
      const [shuffled, next] = shuffle([...p.deck, ...p.aside], state.rng);
      state.rng = next;
      p.deck = shuffled;
      for (const u of p.aside) state.cards[u].zone = 'deck';
      p.aside = [];
      p.mulliganDone = true;
      log(state, action.player, 'info', uids.length ? `${p.name} change ${uids.length} carte${uids.length > 1 ? 's' : ''}.` : `${p.name} garde sa main.`);
      const nextPlayer = other(action.player);
      if (!state.players[nextPlayer].mulliganDone) state.mulliganPlayer = nextPlayer;
      else {
        state.phase = 'playing';
        startTurn(state, state.firstPlayer);
      }
      return { state };
    }

    case 'PLAY_CARD': {
      const reason = cannotPlayReason(state, action.uid);
      if (reason) return fail(reason);
      const card = state.cards[action.uid];
      const def = defOf(state, action.uid);
      const player = state.players[card.owner];
      payMana(state, card.owner, def.spire);
      const spire = player.spire;
      const keywords = cardKeywords(def, spire);
      const cost = def.spire ? ` (${def.spire} mana)` : '';
      if (categoryOf(def) === 'drawing') {
        const eternal = keywords.includes('Éternel');
        if (eternal) enterBoard(state, card, keywords, true);
        else moveTo(state, card, 'discard');
        log(state, card.owner, 'play', `${player.name} lance ${def.name}${cost}, à la Spire ${spire}${eternal ? ' : il reste en jeu (Éternel)' : ''}. Effet à appliquer.`);
      } else {
        enterBoard(state, card, keywords, false);
        log(state, card.owner, 'play', `${player.name} pose ${def.name}${cost}${card.exhausted ? ' (arrive engagé)' : ''}.`);
      }
      return { state };
    }

    case 'ATTACK': {
      const reason = cannotAttackReason(state, action.attacker) ?? cannotTargetReason(state, action.target);
      if (reason) return fail(reason);
      const me = state.active;
      const enemy = other(me);
      if (action.attacker === HERO_ATTACKER) state.players[me].heroExhausted = true;
      else state.cards[action.attacker].exhausted = true;
      // Attaque sur le Héros : le défenseur peut intercepter avec une carte redressée qui a Interception.
      if (action.target.kind === 'hero' && interceptorsOf(state, enemy).length) {
        state.pending = { kind: 'intercept', attacker: action.attacker, defender: enemy };
        log(state, me, 'attack', `${attackerName(state, action.attacker)} attaque le Héros de ${state.players[enemy].name}…`);
        return { state };
      }
      resolveAttack(state, action.attacker, action.target);
      return { state };
    }

    case 'INTERCEPT': {
      const pending = state.pending;
      if (!pending) return fail('Aucune attaque à intercepter.');
      if (action.uid && !interceptorsOf(state, pending.defender).includes(action.uid)) return fail('Cette carte ne peut pas intercepter.');
      state.pending = null;
      if (action.uid) {
        state.cards[action.uid].exhausted = true;
        log(state, pending.defender, 'attack', `${defOf(state, action.uid).name} intercepte l’attaque !`);
        resolveAttack(state, pending.attacker, { kind: 'card', uid: action.uid });
      } else {
        resolveAttack(state, pending.attacker, { kind: 'hero', player: pending.defender });
      }
      return { state };
    }

    case 'TAP': {
      const { target, mode } = action;
      const engaged = mode !== 'disengage';
      if (target.kind === 'hero') {
        const p = state.players[target.player];
        if (mode === 'use' && p.heroExhausted) return fail('Le Héros est déjà engagé.');
        p.heroExhausted = engaged;
        log(state, target.player, mode === 'use' ? 'play' : 'manual', mode === 'use' ? `Le Héros de ${p.name} utilise son pouvoir. Effet à appliquer.` : `Héros de ${p.name} ${engaged ? 'engagé' : 'redressé'} (manuel).`);
        return { state };
      }
      const card = state.cards[target.uid];
      if (!card || (card.zone !== 'board' && card.zone !== 'mana')) return fail("Cette carte n'est pas en jeu.");
      if (mode === 'use') {
        const reason = cannotUseReason(state, target.uid);
        if (reason) return fail(reason);
      }
      card.exhausted = engaged;
      const name = defOf(state, card.uid).name;
      log(state, card.owner, mode === 'use' ? 'play' : 'manual', mode === 'use' ? `${name} s’engage pour son effet. Effet à appliquer.` : `${name} ${engaged ? 'engagée' : 'redressée'} (manuel).`);
      return { state };
    }

    case 'HERO_POWER': {
      const p = state.players[action.player];
      if (state.phase !== 'playing') return fail('La partie n’est pas en cours.');
      if (!p.heroDefId) return fail("Tu n'as pas de Héros.");
      if (p.heroPowerTurn === state.turn) return fail('Le pouvoir du Héros a déjà été utilisé ce tour-ci.');
      p.heroPowerTurn = state.turn;
      log(state, action.player, 'play', `${p.name} utilise le pouvoir de ${state.defs[p.heroDefId].name}. Effet à appliquer.`);
      return { state };
    }

    case 'ULTIMATE': {
      const reason = cannotUltimateReason(state, action.uid);
      if (reason) return fail(reason);
      const card = state.cards[action.uid];
      const p = state.players[card.owner];
      card.flipped = true;
      log(state, card.owner, 'play', `${p.name} joue l’Ultime ${defOf(state, action.uid).name} ! Effet à appliquer.`);
      if (RULES.spireAfterUltimate !== null) {
        const before = p.spire;
        p.spire = clampSpire(RULES.spireAfterUltimate);
        log(state, card.owner, 'spire', `${p.name} redescend : Spire ${before} → ${p.spire}.`);
      }
      return { state };
    }

    case 'END_TURN': {
      if (state.pending) return fail('Une interception est en attente.');
      const p = state.players[state.active];
      const excess = p.hand.length - RULES.handLimit;
      if (excess > 0) {
        const discard = [...new Set(action.discard ?? [])].filter(u => p.hand.includes(u));
        if (discard.length !== excess) return fail(`Main pleine : défausse ${excess} carte${excess > 1 ? 's' : ''} (${RULES.handLimit} maximum).`);
        for (const u of discard) moveTo(state, state.cards[u], 'discard');
        log(state, p.index, 'info', `${p.name} défausse ${excess} carte${excess > 1 ? 's' : ''} (main limitée à ${RULES.handLimit}).`);
      }
      p.heroAttackBonus = 0;
      // Vigueur : se redresse à la fin du tour de son propriétaire.
      for (const uid of p.board) if (hasKeyword(state, uid, 'Vigueur')) state.cards[uid].exhausted = false;
      log(state, p.index, 'turn', `${p.name} termine son tour.`);
      startTurn(state, other(state.active));
      return { state };
    }

    case 'DRAW': {
      drawCards(state, action.player, 1);
      log(state, action.player, 'manual', `${state.players[action.player].name} pioche une carte (manuel).`);
      return { state };
    }

    case 'ADJUST': {
      const { target, stat, delta } = action;
      if (target.kind === 'hero') {
        const player = state.players[target.player];
        if (stat === 'spire') {
          const before = player.spire;
          player.spire = clampSpire(player.spire + delta);
          log(state, target.player, 'spire', `${player.name} : Spire ${before} → ${player.spire} (effet).`);
        } else if (stat === 'shields') {
          player.shields = Math.max(0, player.shields + delta);
          log(state, target.player, 'manual', `${player.name} : ${player.shields} bouclier${player.shields > 1 ? 's' : ''}.`);
        } else if (stat === 'heroAttack') {
          player.heroAttackBonus += delta;
          log(state, target.player, 'manual', `Héros de ${player.name} : ATK ${delta > 0 ? '+' : ''}${delta} jusqu’à la fin du tour.`);
        } else {
          const heal = stat === 'damage' ? -delta : delta;
          if (heal > 0) {
            player.heroHealth += heal;
            log(state, target.player, 'manual', `Le Héros de ${player.name} est soigné de ${heal} (reste ${player.heroHealth}).`);
          } else damageHero(state, target.player, -heal, `Le Héros de ${player.name} subit des blessures`);
        }
        return { state };
      }
      const card = state.cards[target.uid];
      if (!card) return fail('Carte introuvable.');
      if (stat === 'damage') card.damage = Math.max(0, card.damage + delta);
      else if (stat === 'attack') card.attackBonus += delta;
      else if (stat === 'health') card.healthBonus += delta;
      log(state, card.owner, 'manual', `${defOf(state, card.uid).name} : ${stat === 'attack' ? 'ATK' : 'PV'} ${delta > 0 ? '+' : ''}${stat === 'damage' ? -delta : delta} (manuel).`);
      checkDeaths(state);
      return { state };
    }

    case 'KEYWORD': {
      const card = state.cards[action.uid];
      if (!card) return fail('Carte introuvable.');
      card.keywords = action.on ? [...new Set([...card.keywords, action.keyword])] : card.keywords.filter(k => k !== action.keyword);
      log(state, card.owner, 'manual', `${defOf(state, card.uid).name} ${action.on ? 'gagne' : 'perd'} ${action.keyword} (manuel).`);
      return { state };
    }

    case 'MOVE': {
      const card = state.cards[action.uid];
      if (!card || card.zone === 'mana') return fail('Cette carte ne peut pas être déplacée.');
      const labels = { deck: 'sur le deck', hand: 'en main', board: 'sur le terrain', discard: 'dans la défausse' } as const;
      if (action.to === 'board') {
        if (state.players[card.owner].board.length >= RULES.boardSlots && card.zone !== 'board') return fail(`Le terrain est plein (${RULES.boardSlots} emplacements).`);
        const def = defOf(state, card.uid);
        enterBoard(state, card, cardKeywords(def, state.players[card.owner].spire), categoryOf(def) === 'drawing');
      } else {
        moveTo(state, card, action.to);
        resetCard(card);
      }
      log(state, card.owner, 'manual', `${defOf(state, card.uid).name} est placée ${labels[action.to]} (manuel).`);
      return { state };
    }

    case 'CONCEDE': {
      endGame(state, other(action.player), `${state.players[action.player].name} abandonne.`);
      return { state };
    }
  }
}

/* ---------- Étapes internes (modifient l'état copié) ---------- */

const clampSpire = (value: number) => Math.max(RULES.spireMin, Math.min(RULES.spireMax, value));

function attackerName(state: GameState, attacker: Attacker) {
  return attacker === HERO_ATTACKER ? `Le Héros de ${state.players[state.active].name}` : defOf(state, attacker).name;
}

/** Combat : blessures à la cible, puis réplique d'une carte attaquée (avec son ATK). */
function resolveAttack(state: GameState, attacker: Attacker, target: Target) {
  const me = state.active;
  const byHero = attacker === HERO_ATTACKER;
  const name = attackerName(state, attacker);
  const power = byHero ? heroAttackOf(state, me) : attackOf(state, attacker);
  if (target.kind === 'hero') {
    damageHero(state, target.player, power, `${name} attaque le Héros de ${state.players[target.player].name}`);
  } else {
    const defender = target.uid;
    const riposte = canRiposte(state, defender, attacker);
    log(state, me, 'attack', `${name} attaque ${defOf(state, defender).name}${riposte ? ', qui réplique' : ''}.`);
    const back = riposte ? attackOf(state, defender) : 0;
    damageCard(state, defender, power, true);
    if (riposte) {
      if (byHero) damageHero(state, me, back, `${defOf(state, defender).name} réplique`);
      else damageCard(state, attacker, back, true);
    }
  }
  // Une arme perd 1 point de durabilité à chaque attaque du Héros.
  if (byHero) for (const uid of weaponsOf(state, me)) if (attackOf(state, uid) > 0) state.cards[uid].damage += 1;
  checkDeaths(state);
}

/** Paie un coût en engageant des cartes de mana redressées. */
function payMana(state: GameState, player: PlayerIndex, amount: number) {
  let left = amount;
  for (const uid of state.players[player].mana) {
    if (left <= 0) break;
    if (!state.cards[uid].exhausted) {
      state.cards[uid].exhausted = true;
      left--;
    }
  }
}

function log(state: GameState, player: PlayerIndex | null, kind: LogKind, text: string) {
  state.log.push({ turn: state.turn, player, kind, text });
}

function resetCard(card: CardInstance) {
  Object.assign(card, { damage: 0, attackBonus: 0, healthBonus: 0, exhausted: false, keywords: [], eternal: false });
}

/** Une carte arrive sur le terrain, redressée, avec ses mots-clés (lus à la Spire où elle est jouée). */
function enterBoard(state: GameState, card: CardInstance, keywords: string[], eternal: boolean) {
  moveTo(state, card, 'board');
  Object.assign(card, { damage: 0, attackBonus: 0, healthBonus: 0, keywords, eternal, enteredOnTurn: state.turn });
  card.exhausted = arrivesExhausted(defOf(state, card.uid));
}

/** Blessures infligées à une carte (Robuste et Immunité au combat appliqués). */
function damageCard(state: GameState, uid: string, amount: number, combat: boolean) {
  let value = amount;
  if (combat && hasKeyword(state, uid, 'Immunité au combat')) value = 0;
  if (value > 0 && hasKeyword(state, uid, 'Robuste')) value -= 1;
  state.cards[uid].damage += Math.max(0, value);
}

function moveTo(state: GameState, card: CardInstance, zone: Zone) {
  const player = state.players[card.owner];
  for (const z of ZONES) {
    const i = player[z].indexOf(card.uid);
    if (i >= 0) player[z].splice(i, 1);
  }
  player[zone].push(card.uid);
  card.zone = zone;
}

/** Début de tour : tout se redresse (cartes, Héros, mana) ; à partir du 2e tour, la Spire monte de 1 et on pioche 2 cartes. */
function startTurn(state: GameState, player: PlayerIndex) {
  state.turn += 1;
  state.active = player;
  const p = state.players[player];
  for (const uid of [...p.board, ...p.mana]) state.cards[uid].exhausted = false;
  p.heroExhausted = false;
  if (p.turnsPlayed > 0) {
    p.spire = clampSpire(p.spire + 1);
    drawCards(state, player, RULES.drawPerTurn);
  }
  p.turnsPlayed += 1;
  log(state, player, 'turn', `Tour ${state.turn} — ${p.name} (Spire ${p.spire}).`);
}

function drawCards(state: GameState, player: PlayerIndex, count: number) {
  const p = state.players[player];
  for (let i = 0; i < count; i++) {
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

/** Blessures au Héros : les boucliers les absorbent d'abord (1 bouclier = 1 blessure). */
function damageHero(state: GameState, player: PlayerIndex, amount: number, reason: string) {
  const p = state.players[player];
  const absorbed = Math.min(p.shields, Math.max(0, amount));
  p.shields -= absorbed;
  const rest = Math.max(0, amount - absorbed);
  p.heroHealth -= rest;
  const shieldNote = absorbed ? ` (${absorbed} absorbée${absorbed > 1 ? 's' : ''} par les boucliers)` : '';
  log(state, player, 'damage', `${reason} : ${amount} blessure${amount > 1 ? 's' : ''}${shieldNote}, reste ${p.heroHealth} PV.`);
  checkHeroes(state);
}

/** Les Personnages sans PV restants et les armes sans durabilité partent à la défausse. */
function checkDeaths(state: GameState) {
  for (const p of state.players) {
    for (const uid of p.board.slice()) {
      const weapon = isWeapon(defOf(state, uid));
      if ((isAlly(state, uid) || weapon) && healthOf(state, uid) <= 0) {
        const card = state.cards[uid];
        const name = defOf(state, uid).name;
        moveTo(state, card, 'discard');
        resetCard(card);
        log(state, card.owner, 'destroy', weapon ? `${name} se brise.` : `${name} est détruit.`);
      }
    }
  }
}

function checkHeroes(state: GameState) {
  if (state.phase === 'over') return;
  const dead = state.players.filter(p => p.heroHealth <= 0);
  if (dead.length === 2) endGame(state, null, 'Les deux Héros tombent en même temps : égalité.');
  else if (dead.length === 1) endGame(state, other(dead[0].index), `Le Héros de ${dead[0].name} est vaincu.`);
}

function endGame(state: GameState, winner: PlayerIndex | null, reason: string) {
  state.phase = 'over';
  state.pending = null;
  state.winner = winner;
  log(state, winner, 'end', `${reason} ${winner === null ? '' : `${state.players[winner].name} remporte la partie !`}`.trim());
}

/** Texte de la carte à la Spire actuelle (pour l'aide à l'affichage). */
export const activeTextOf = (state: GameState, uid: string) => activeText(defOf(state, uid), state.players[state.cards[uid].owner].spire).text;

export const heroTarget = (player: PlayerIndex): Target => ({ kind: 'hero', player });
export const cardTarget = (uid: string): Target => ({ kind: 'card', uid });
