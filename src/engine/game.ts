/* ==========================================================================
   Moteur de jeu : création d'une partie et application des actions.
   applyAction() ne modifie jamais l'état reçu : il en renvoie une copie.
   Les effets des cartes sont dans effects.ts (cadre) et scripts.ts (cartes).
   ========================================================================== */

import type { Action, ActionResult, Attacker, CardDef, DeckList, GameState, PlayerIndex, PlayerState, Target } from './types';
import { HERO_ATTACKER } from './types';
import { HERO_TYPE, RULES } from './rules';
import { activeText, cardKeywords, isLegendDef } from './keywords';
import { TOKEN_ONLY } from './rules';
import { shuffle } from './rng';
import {
  attackOf, categoryOf, changeSpire, checkDeaths, clampSpire, costOf, dealDamage, defOf, drawCards, emit, enterBoard, hasKeyword, healHero,
  heroAttackOf, heroHasReach, isAlly, isSummoningSick, log, manaAvailable, moveTo, newCardInstance, other, payMana, resetCard, spireLockedFor, endGame,
  destroyCard, weaponsOf, createToken, recordPlayed, boardUsed,
  hooks, heroDefOf, healthOf, mustPlayUltimate, ULTIMATE_FIRST,
} from './core';
import { REPLAY_ETERNAL, abilityReason, answer, canReplayEternal, drive, extraPlayReason, heroPowerOf, pushEffect, putIntoPlay, quickNow, quickPlayable, replayEternalReason, scriptOf } from './effects';

export {
  attackOf, categoryOf, defOf, faceDownLegends, hasKeyword, healthOf, heroAttackOf, heroDefOf, isAlly, isSummoningSick, manaAvailable, manaTotal, other,
  costOf,
} from './core';
export { abilitiesOf, isAutomated, manualNote, heroPowerOf } from './effects';

/* ---------- Ce qu'on peut faire ---------- */

const busy = (state: GameState) => !!state.resolving || !!state.pending;

/** Pourquoi une carte ne peut pas être jouée (null = elle peut l'être). */
export function cannotPlayReason(state: GameState, uid: string): string | null {
  const card = state.cards[uid];
  if (!card) return 'Carte introuvable.';
  if (state.phase !== 'playing') return state.phase === 'mulligan' ? 'Termine d’abord le mulligan.' : 'La partie est terminée.';
  if (card.zone !== 'hand') return "Cette carte n'est pas dans ta main.";
  const def = defOf(state, uid);
  if (state.resolving) return 'Un effet est en cours : réponds d’abord à la question.';
  // Fenêtre de réponse : seul le défenseur joue, et seulement des cartes rapides.
  if (state.pending && !(state.pending.kind === 'respond' && card.owner === state.pending.defender && quickNow(state, uid))) {
    return state.pending.kind === 'respond' && card.owner === state.pending.defender ? 'Pendant une réponse, seules les cartes rapides se jouent.' : 'Attends la réponse de ton adversaire.';
  }
  if (card.owner !== state.active && !quickNow(state, uid)) return "Ce n'est pas ton tour (seules les cartes Réaction se jouent pendant le tour adverse).";
  const player = state.players[card.owner];
  // Une légendaire ne se joue qu'en Ultime ; un jeton (Ts'lich du Verrou) ne se joue jamais depuis la main.
  if (isLegendDef(def)) return 'Une légendaire ne se joue qu’en Ultime, depuis ton Imagination.';
  if (TOKEN_ONLY.has(def.id)) return 'C’est un jeton : il est créé par une autre carte.';
  const keywords = cardKeywords(def, player.spire);
  const permanent = categoryOf(def) !== 'drawing' || keywords.includes('Éternel');
  if (categoryOf(def) !== 'drawing' && boardUsed(state, card.owner) >= RULES.boardSlots && !scriptOf(def)?.leavesWhenFull?.(state, uid)) return `Ton terrain est plein (${RULES.boardSlots} emplacements).`;
  if (permanent && def.unique && player.board.some(u => state.cards[u].defId === card.defId)) return `${def.name} est unique : un exemplaire est déjà sur le terrain.`;
  // Spire 6 : l'Ultime d'abord (les cartes de la main attendent).
  if (mustPlayUltimate(state, card.owner)) return ULTIMATE_FIRST;
  const cost = costOf(state, uid);
  if (cost > manaAvailable(state, card.owner)) return `Pas assez de volonté : il faut ${cost}, il t’en reste ${manaAvailable(state, card.owner)}.`;
  return extraPlayReason(state, uid);
}

/** Pourquoi une carte du terrain (ou le Héros, attacker = 'hero') ne peut pas attaquer. */
export function cannotAttackReason(state: GameState, attacker: Attacker): string | null {
  if (state.phase !== 'playing') return 'La partie est terminée.';
  if (busy(state)) return 'Un effet est en cours : réponds d’abord à la question.';
  if (mustPlayUltimate(state, state.active)) return ULTIMATE_FIRST;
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
  if (card.noAttackTurn === state.turn) return 'Il ne peut pas attaquer ce tour-ci.';
  if (isSummoningSick(state, attacker)) return 'Il vient d’arriver : il pourra attaquer au prochain tour.';
  return null;
}

/** Pourquoi cette cible ne peut pas être attaquée (null = elle peut). */
export function cannotTargetReason(state: GameState, target: Target, attacker?: Attacker | null): string | null {
  const enemy = other(state.active);
  if (target.kind === 'hero') return target.player === enemy ? null : 'Tu ne peux attaquer que le Héros adverse.';
  const card = state.cards[target.uid];
  if (!card || card.zone !== 'board' || card.owner !== enemy) return 'Cible invalide.';
  if (!isAlly(state, target.uid)) return 'Seuls les Personnages peuvent être attaqués.';
  const untappedOk = !!attacker && attacker !== HERO_ATTACKER && !!state.cards[attacker] && !!scriptOf(defOf(state, attacker))?.canAttackUntapped?.(state, attacker);
  if (!card.exhausted && !untappedOk) return 'Cette carte est redressée : on ne peut attaquer que les cartes engagées.';
  if (hasKeyword(state, target.uid, 'Inciblable')) return 'Inciblable : cette carte ne peut pas être attaquée.';
  if ((state.players[enemy].tauntUntil ?? -1) >= state.turn) return 'Bjorn : les attaques doivent viser son Héros.';
  if (state.players[enemy].untargetableUntil >= state.turn) return 'Fumigènes : ses permanents ne peuvent pas être ciblés.';
  return null;
}

/** Le joueur a-t-il une carte rapide jouable maintenant (pour ouvrir une fenêtre de réponse) ? */
export const canRespond = (state: GameState, player: PlayerIndex) => quickPlayable(state, player).length > 0;

/** Réponse possible à une capacité : une carte rapide jouable, ou une capacité rapide prête (Gommeur). */
/** Réponse possible (la fenêtre de réponse doit déjà être posée dans state.pending) : une carte Réaction jouable,
    ou une capacité Réaction utilisable maintenant (Informatrice, Saï, Ellana Caldin ciblée…). */
export const canRespondToAbility = (state: GameState, player: PlayerIndex) =>
  canRespond(state, player) || state.players[player].board.some(uid =>
    (scriptOf(defOf(state, uid))?.abilities ?? []).some((a, i) => a.quick && !abilityReason(state, uid, i)));

/** Note une carte jouée (historique et mise en avant à l'écran). */
const record = recordPlayed;

/** Cartes du défenseur qui peuvent intercepter une attaque visant son Héros. */
export const interceptorsOf = (state: GameState, player: PlayerIndex) =>
  state.players[player].board.filter(uid => hasKeyword(state, uid, 'Interception') && !state.cards[uid].exhausted && isAlly(state, uid));

/** La cible réplique-t-elle ? (avec de l'attaque, et pas contre Portée) */
export function canRiposte(state: GameState, defender: string, attacker: Attacker): boolean {
  if (!isAlly(state, defender) || attackOf(state, defender) <= 0) return false;
  if (attacker === HERO_ATTACKER) return !heroHasReach(state, state.active);
  if (state.cards[attacker] && scriptOf(defOf(state, attacker))?.noRiposte) return false; // Ellana Caldin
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
  if (busy(state)) return 'Un effet est en cours.';
  if (!card || card.zone !== 'mana') return 'Seules les légendaires de la zone de mana se jouent en Ultime.';
  if (card.owner !== state.active) return "Ce n'est pas ton tour.";
  if (card.flipped) return 'Cet Ultime a déjà été joué.';
  if (!isLegendDef(defOf(state, uid))) return 'Cette carte de volonté n’a pas d’Ultime.';
  const spire = state.players[card.owner].spire;
  const ultAt = heroDefOf(state, card.owner)?.id === 'custom-1797175413413' ? 5 : RULES.ultimateSpire; // Héros Violet 2
  if (spire < ultAt) return `L’Ultime se joue à la Spire ${ultAt} (tu es à ${spire}).`;
  return scriptOf(defOf(state, uid))?.canPlay?.(state, uid) ?? null;
}

export function cannotHeroPowerReason(state: GameState, player: PlayerIndex): string | null {
  const p = state.players[player];
  if (state.phase !== 'playing') return 'La partie n’est pas en cours.';
  if (busy(state)) return 'Un effet est en cours.';
  if (!p.heroDefId) return "Tu n'as pas de Héros.";
  if (player !== state.active) return "Ce n'est pas ton tour.";
  if (p.heroPowerTurn === state.turn) return 'Le pouvoir du Héros a déjà été utilisé ce tour-ci.';
  if (mustPlayUltimate(state, player)) return ULTIMATE_FIRST;
  const power = heroPowerOf(state, player);
  if (power && power.cost > manaAvailable(state, player)) return `Il faut ${power.cost} volonté.`;
  if (power?.tap && p.heroExhausted) return 'Ton Héros est déjà épuisé.';
  return null;
}

/* ---------- Création d'une partie ---------- */

export interface NewGameOptions {
  decks: [DeckList, DeckList];
  names: [string, string];
  seed: number;
  firstPlayer?: PlayerIndex;
  /** Tapis de jeu de chaque joueur. */
  mats?: [string | null, string | null];
}

/** Carte de mana de remplacement quand un deck a moins de 3 légendaires. */
const MANA_PLACEHOLDER: CardDef = {
  id: 'mana', name: 'Volonté', type: 'Volonté', subtype: '', color: 'Gris', rarity: 'Commun', set: '', spire: 0, text: 'Carte de volonté (pas d’Ultime).',
  attack: 0, health: 0, showAttack: false, showHealth: false, showSpire: false, fullArt: false, unique: false, reaction: null,
};

export function createGame({ decks, names, seed, firstPlayer = 0, mats }: NewGameOptions): GameState {
  const defs: Record<string, CardDef> = {};
  const cards: GameState['cards'] = {};
  let rng = seed >>> 0;
  let counter = 0;
  const newCard = (defId: string, owner: PlayerIndex, zone: 'deck' | 'mana'): string => {
    const uid = `c${++counter}`;
    cards[uid] = newCardInstance(uid, defId, owner, zone);
    return uid;
  };

  const players = decks.map((deck, index): PlayerState => {
    const owner = index as PlayerIndex;
    // Définitions préfixées par le joueur : deux decks peuvent contenir des cartes de même id mais de contenu différent.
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
      index: owner, name: names[index], deckName: deck.name, heroDefId, heroHealth, heroMaxHealth: heroHealth,
      heroExhausted: false, heroAttackBonus: 0, shields: 0, heroPowerTurn: 0, heroTriggerTurn: 0,
      prevent: 0, preventUntil: 0, fortress: false, damageBonus: 0, damageBonusTurn: 0, tempMana: 0, tempManaTurn: 0, freePlayTurn: 0, noHealTurn: 0,
      spireLockUntil: 0, spireWatch: [], untargetableUntil: 0, nextCharBuff: null, heroNoRiposteTurn: 0, sabre: false, chroniquesTurn: 0, tiersTurn: 0, tiersCount: 0,
      daggersTurn: 0, daggersCount: 0, chasseTurn: 0, daggersNoInterceptTurn: 0, lockedTier: null, blocage: null,
      spire: RULES.startingSpire[order], turnsPlayed: 0, mulliganDone: false,
      deck: shuffled, hand: [], board: [], mana, discard: [], aside: [],
    };
  }) as [PlayerState, PlayerState];

  const state: GameState = {
    turn: 0, active: firstPlayer, firstPlayer, phase: 'mulligan', mulliganPlayer: firstPlayer, pending: null, queue: [], resolving: null, winner: null,
    players, cards, defs, rng, log: [],
  };
  if (mats) state.players.forEach((p, i) => { p.playmat = mats[i] ?? null; });
  // Ts'lich, maître du verrou : l'adversaire commence avec 3 compteurs Verrou.
  state.players.forEach((_, i) => { if (heroDefOf(state, i as PlayerIndex)?.id === 'tslich-hero-verrou-v1') state.players[other(i as PlayerIndex)].verrou = 3; });
  log(state, null, 'info', `La partie commence. ${players[firstPlayer].name} joue en premier.`);
  drawCards(state, firstPlayer, RULES.startingHand[0]);
  drawCards(state, other(firstPlayer), RULES.startingHand[1]);
  return state;
}

/* ---------- Actions ---------- */

export function applyAction(previous: GameState, action: Action): ActionResult {
  const result = applyRaw(previous, action);
  if (result.error) return result;
  return { state: drive(result.state) };
}

function applyRaw(previous: GameState, action: Action): ActionResult {
  const sandbox = ['ADJUST', 'MOVE', 'KEYWORD', 'TAP', 'DRAW'].includes(action.type);
  if (previous.phase === 'over' && !sandbox) return { state: previous, error: 'La partie est terminée.' };
  if (previous.phase === 'mulligan' && action.type !== 'MULLIGAN' && action.type !== 'CONCEDE') return { state: previous, error: 'Termine d’abord le mulligan.' };
  if (previous.resolving && action.type !== 'CHOOSE' && action.type !== 'CONCEDE' && !sandbox) return { state: previous, error: 'Réponds d’abord à la question en cours.' };
  if (action.type === 'CHOOSE') return answer(previous, action.answer);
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
      const cost = costOf(state, action.uid);
      payMana(state, card.owner, cost);
      // Compteur d'effets « Spire X » réussis ce tour (Alignement astral).
      if (activeText(def, player.spire).tier) {
        if (player.tiersTurn !== state.turn) { player.tiersTurn = state.turn; player.tiersCount = 0; }
        player.tiersCount += 1;
      }
      // Maître Carboist : un effet « ➔ Spire N » (à numéro) qui s'active → +1 PV par Carboist.
      const responding = state.pending?.kind === 'respond' && card.owner === state.pending.defender;
      log(state, card.owner, 'play', `${player.name} joue ${def.name}${cost ? ` (${cost} volonté, reste ${manaAvailable(state, card.owner)})` : ''}, à la Spire ${player.spire}${responding ? ', en réponse' : ''}.`, { refs: [action.uid] });
      record(state, card.owner, card.defId, 'card');
      const before = state.queue.length;
      putIntoPlay(state, action.uid);
      emit(state, { type: 'played', player: card.owner, uid: action.uid, defId: card.defId, amount: cost });
      // Roi Raï : la réduction ne sert qu'une fois.
      if (player.raiDiscountTurn === state.turn && /ra[ïi]/i.test(def.subtype) && categoryOf(def) === 'ally') player.raiDiscountTurn = 0;
      if (responding) {
        // Une réponse se résout avant ce à quoi elle répond.
        const added = state.queue.splice(before);
        for (const ref of added) ref.response = true;
        state.queue.unshift(...added);
      }
      // Les réponses aux blessures des effets se proposent au moment des blessures (effects.ts).
      return { state };
    }

    case 'ATTACK': {
      const reason = cannotAttackReason(state, action.attacker) ?? cannotTargetReason(state, action.target, action.attacker);
      if (reason) return fail(reason);
      const me = state.active;
      const enemy = other(me);
      state.players[me].attackedTurn = state.turn;
      if (action.attacker === HERO_ATTACKER) state.players[me].heroExhausted = true;
      else state.cards[action.attacker].exhausted = true;
      // Ts'lich (Hautes Spires) attaque un personnage redressé : il l'engage.
      if (action.target.kind === 'card' && !state.cards[action.target.uid].exhausted) {
        state.cards[action.target.uid].exhausted = true;
        log(state, me, 'attack', `${defOf(state, action.target.uid).name} est engagé par l’attaque.`);
        // Engager un permanent adverse : le Héros Ts'lich peut réagir.
        const p = state.players[me];
        if (p.engaged?.turn !== state.turn) p.engaged = { turn: state.turn, uids: [] };
        if (!p.engaged.uids.includes(action.target.uid)) p.engaged.uids.push(action.target.uid);
        emit(state, { type: 'engagedEnemy', player: enemy, byPlayer: me, uid: action.target.uid });
      }
      // Le défenseur peut d'abord répondre avec une Réaction (Blindage, Figé…),
      // sauf si l'attaquant est Furtif : pas de Réaction en réponse à son attaque.
      const furtif = action.attacker !== HERO_ATTACKER && (hasKeyword(state, action.attacker, 'Furtif') || state.cards[action.attacker].furtifTurn === state.turn);
      if (furtif) log(state, me, 'attack', `${defOf(state, action.attacker).name} est Furtif : pas de Réaction possible.`);
      state.pending = { kind: 'respond', defender: enemy, attack: { attacker: action.attacker, target: action.target } };
      if (!furtif && canRespondToAbility(state, enemy)) {
        log(state, me, 'attack', `${attackerName(state, action.attacker)} attaque… ${state.players[enemy].name} peut répondre.`);
        return { state };
      }
      state.pending = null;
      continueAttack(state, action.attacker, action.target);
      return { state };
    }

    case 'PASS': {
      const pending = state.pending;
      if (pending?.kind !== 'respond') return fail('Aucune réponse en attente.');
      state.pending = null;
      // La carte dont on contrait la capacité a été détruite (Gommeur) : sa capacité ne se résout pas.
      if (pending.ability && pending.uid && state.cards[pending.uid]?.zone !== 'board') {
        state.queue = state.queue.filter(r => !(r.kind === 'ability' && r.uid === pending.uid));
        log(state, pending.defender, 'info', 'La capacité est annulée.');
      }
      if (pending.attack && pending.cancelled) {
        log(state, pending.defender, 'attack', 'L’attaque est annulée.');
      } else if (pending.attack) {
        const { attacker, target } = pending.attack;
        // L'attaquant a pu disparaître pendant la réponse.
        if (attacker !== HERO_ATTACKER && state.cards[attacker]?.zone !== 'board') return { state };
        if (target.kind === 'card' && state.cards[target.uid]?.zone !== 'board') return { state };
        continueAttack(state, attacker, target);
      }
      return { state };
    }

    case 'INTERCEPT': {
      const pending = state.pending;
      if (pending?.kind !== 'intercept') return fail('Aucune attaque à intercepter.');
      if (action.uid && !interceptorsOf(state, pending.defender).includes(action.uid)) return fail('Cette carte ne peut pas intercepter.');
      state.pending = null;
      if (action.uid) {
        state.cards[action.uid].exhausted = true;
        log(state, pending.defender, 'attack', `${defOf(state, action.uid).name} intercepte l’attaque !`);
        emit(state, { type: 'intercepted', player: pending.defender, uid: action.uid, defId: state.cards[action.uid].defId });
        resolveAttack(state, pending.attacker, { kind: 'card', uid: action.uid });
      } else {
        resolveAttack(state, pending.attacker, { kind: 'hero', player: pending.defender });
      }
      return { state };
    }

    case 'ABILITY': {
      // Ewilan the chosen one : engager un Dessin Éternel en payant son coût pour refaire son effet.
      if (action.index === REPLAY_ETERNAL) {
        if (!canReplayEternal(state, action.uid)) return fail('Ce Dessin ne peut pas être réactivé.');
        const why = replayEternalReason(state, action.uid);
        if (why) return fail(why);
        const card = state.cards[action.uid];
        payMana(state, card.owner, costOf(state, action.uid));
        card.exhausted = true;
        record(state, card.owner, card.defId, 'ability', 'effet réactivé');
        pushEffect(state, { kind: 'play', player: card.owner, uid: action.uid, defId: card.defId, spire: state.players[card.owner].spire });
        return { state };
      }
      const reason = abilityReason(state, action.uid, action.index);
      if (reason) return fail(reason);
      const card = state.cards[action.uid];
      const ability = scriptOf(defOf(state, action.uid))!.abilities![action.index];
      const owner = card.owner;
      const ref = { kind: 'ability' as const, player: owner, uid: action.uid, defId: card.defId, spire: state.players[owner].spire, ability: action.index };
      log(state, owner, 'play', `${defOf(state, action.uid).name} : ${ability.label}.`);
      record(state, owner, card.defId, 'ability', ability.label);
      if (ability.cost?.mana) payMana(state, owner, ability.cost.mana);
      if (ability.cost?.counter) card.counters -= 1;
      if (ability.cost?.tap) card.exhausted = true;
      if (ability.cost?.sacrifice) { destroyCard(state, action.uid, owner); state.players[owner].sacrificedTurn = state.turn; }
      const responding = state.pending?.kind === 'respond' && owner === state.pending.defender;
      const before = state.queue.length;
      pushEffect(state, ref);
      if (responding) {
        // Capacité utilisée en réponse (Gommeur…) : elle se résout d'abord.
        const added = state.queue.splice(before);
        for (const r of added) r.response = true;
        state.queue.unshift(...added);
      } else if (owner === state.active && canRespondToAbility(state, other(owner))) {
        // Rapide « en réponse à une capacité » (Vent désorientant, Gommeur).
        state.pending = { kind: 'respond', defender: other(owner), uid: action.uid, ability: true };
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
        log(state, target.player, mode === 'use' ? 'play' : 'manual', mode === 'use' ? `Le Héros de ${p.name} s’engage. Effet à appliquer.` : `Héros de ${p.name} ${engaged ? 'engagé' : 'redressé'} (manuel).`);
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
      const reason = cannotHeroPowerReason(state, action.player);
      if (reason) return fail(reason);
      const p = state.players[action.player];
      const power = heroPowerOf(state, action.player);
      p.heroPowerTurn = state.turn;
      if (!power) {
        log(state, action.player, 'play', `${p.name} utilise le pouvoir de ${state.defs[p.heroDefId!].name}. Effet à appliquer.`);
        return { state };
      }
      payMana(state, action.player, power.cost);
      if (power.tap) p.heroExhausted = true; // « Épuisez moi : … »
      record(state, action.player, p.heroDefId, 'power');
      log(state, action.player, 'play', `${p.name} utilise le pouvoir de ${state.defs[p.heroDefId!].name} : ${power.label}.`);
      pushEffect(state, { kind: 'power', player: action.player, uid: null, defId: p.heroDefId, spire: p.spire });
      return { state };
    }

    case 'ULTIMATE': {
      const reason = cannotUltimateReason(state, action.uid);
      if (reason) return fail(reason);
      const card = state.cards[action.uid];
      const p = state.players[card.owner];
      const spire = p.spire;
      card.flipped = true;
      log(state, card.owner, 'play', `${p.name} joue l’Ultime ${defOf(state, action.uid).name} !`);
      if (RULES.spireAfterUltimate !== null && !spireLockedFor(state, card.owner)) {
        const before = p.spire;
        p.spire = clampSpire(RULES.spireAfterUltimate);
        if (p.spire !== before) {
          log(state, card.owner, 'spire', `${p.name} redescend : Spire ${before} → ${p.spire}.`);
          emit(state, { type: 'spireChanged', player: card.owner, amount: p.spire - before });
        }
      }
      record(state, card.owner, card.defId, 'ultimate');
      // Légendaire permanente (Objet, Personnage avec des PV) : une copie va sur le terrain ;
      // la carte, elle, reste retournée dans la zone de volonté et compte toujours comme 1 volonté.
      const ultDef = defOf(state, action.uid);
      const cat = categoryOf(ultDef);
      if (scriptOf(ultDef)?.attachToHero) {
        // Sabre d'Edwin : il s'attache au Héros (affiché sous lui) au lieu d'aller sur le terrain.
        p.heroAttached = [...(p.heroAttached ?? []), card.defId];
      } else if (!scriptOf(ultDef)?.placesItself && (cat === 'object' || (cat === 'ally' && ultDef.health > 0))) {
        createToken(state, card.owner, { ...ultDef, id: `${ultDef.id}-copie` }, cardKeywords(ultDef, spire));
      }
      pushEffect(state, { kind: 'ultimate', player: card.owner, uid: action.uid, defId: card.defId, spire });
      return { state };
    }

    case 'END_TURN': {
      if (state.pending) return fail('Attends la réponse de ton adversaire.');
      const me = state.active;
      const p = state.players[me];
      // Spire 6 : jouer un Ultime est obligatoire (s'il y en a un de jouable).
      if (p.spire >= RULES.ultimateSpire && p.mana.some(u => !cannotUltimateReason(state, u))) return fail(`Spire ${RULES.ultimateSpire} : tu dois jouer un Ultime (clic sur une de tes légendaires) avant de finir ton tour.`);
      const excess = p.hand.length - RULES.handLimit;
      if (excess > 0) {
        const discard = [...new Set(action.discard ?? [])].filter(u => p.hand.includes(u));
        if (discard.length !== excess) return fail(`Main pleine : défausse ${excess} carte${excess > 1 ? 's' : ''} (${RULES.handLimit} maximum).`);
        for (const u of discard) moveTo(state, state.cards[u], 'discard');
        log(state, me, 'info', `${p.name} défausse ${excess} carte${excess > 1 ? 's' : ''} (main limitée à ${RULES.handLimit}).`);
      }
      // Forteresse imprenable : à la fin du tour adverse, les blessures non prévenues reviennent à l'adversaire.
      const foe = state.players[other(me)];
      if (foe.fortress && foe.preventUntil <= state.turn) {
        if (foe.prevent > 0) dealDamage(state, { kind: 'hero', player: me }, foe.prevent, { reason: 'Forteresse imprenable' });
        foe.fortress = false;
        foe.prevent = 0;
      }
      endOfTurnCleanup(state, me);
      log(state, me, 'turn', `${p.name} termine son tour.`);
      if (state.phase === 'over') return { state };
      startTurn(state, other(me));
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
        if (stat === 'spire') changeSpire(state, target.player, delta, 'manuel');
        else if (stat === 'shields') {
          player.shields = Math.max(0, player.shields + delta);
          log(state, target.player, 'manual', `${player.name} : ${player.shields} bouclier${player.shields > 1 ? 's' : ''}.`);
        } else if (stat === 'heroAttack') {
          player.heroAttackBonus += delta;
          log(state, target.player, 'manual', `Héros de ${player.name} : ATK ${delta > 0 ? '+' : ''}${delta} jusqu’à la fin du tour.`);
        } else {
          const heal = stat === 'damage' ? -delta : delta;
          if (heal > 0) healHero(state, target.player, heal);
          else dealDamage(state, target, -heal, { reason: 'Manuel' });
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
      const name = defOf(state, card.uid).name;
      if (action.to === 'board') {
        if (boardUsed(state, card.owner) >= RULES.boardSlots && card.zone !== 'board') return fail(`Le terrain est plein (${RULES.boardSlots} emplacements).`);
        const def = defOf(state, card.uid);
        enterBoard(state, card, cardKeywords(def, state.players[card.owner].spire), categoryOf(def) === 'drawing');
      } else {
        moveTo(state, card, action.to);
        if (state.cards[card.uid]) resetCard(card);
      }
      log(state, card.owner, 'manual', `${name} est placée ${labels[action.to]} (manuel).`);
      return { state };
    }

    case 'CONCEDE': {
      endGame(state, other(action.player), `${state.players[action.player].name} abandonne.`);
      return { state };
    }
  }
  return fail('Action inconnue.');
}

/* ---------- Étapes internes (modifient l'état copié) ---------- */


function attackerName(state: GameState, attacker: Attacker) {
  return attacker === HERO_ATTACKER ? `Le Héros de ${state.players[state.active].name}` : defOf(state, attacker).name;
}

/** Après la fenêtre de réponse : interception possible si le Héros est visé, sinon le combat. */
function continueAttack(state: GameState, attacker: Attacker, target: Target) {
  const me = state.active;
  const enemy = other(me);
  // Dague Ellana : les attaques du Héros ignorent Interception ce tour.
  const ignore = attacker === HERO_ATTACKER && state.players[me].heroIgnoreInterceptTurn === state.turn;
  if (target.kind === 'hero' && !ignore && interceptorsOf(state, enemy).length) {
    state.pending = { kind: 'intercept', attacker, defender: enemy };
    log(state, me, 'attack', `${attackerName(state, attacker)} attaque le Héros de ${state.players[enemy].name}…`);
    return;
  }
  resolveAttack(state, attacker, target);
}

/** Attaque déclarée : les effets « Lorsque j'attaque » se résolvent d'abord, puis le combat. */
function resolveAttack(state: GameState, attacker: Attacker, target: Target) {
  const me = state.active;
  if (attacker !== HERO_ATTACKER && state.cards[attacker]) {
    scriptOf(defOf(state, attacker))?.onAttackNow?.(state, attacker);
    const before = state.queue.length;
    emit(state, { type: 'attacked', player: me, uid: attacker, defId: state.cards[attacker].defId });
    if (state.queue.length > before) {
      state.queue.push({ kind: 'combat', player: me, uid: null, defId: null, spire: state.players[me].spire, data: { attacker, target } });
      return;
    }
  }
  fight(state, attacker, target);
}

hooks.combat = (state, data) => {
  const attacker = data.attacker as Attacker;
  const target = data.target as Target;
  const me = state.active;
  // L'attaquant a quitté le terrain (ou la cible) pendant les effets « Lorsque j'attaque » : pas de combat.
  if (attacker !== HERO_ATTACKER && state.cards[attacker]?.zone !== 'board') return log(state, me, 'attack', 'L’attaquant n’est plus en jeu : le combat n’a pas lieu.');
  if (target.kind === 'card' && state.cards[target.uid]?.zone !== 'board') return log(state, me, 'attack', 'La cible n’est plus en jeu : le combat n’a pas lieu.');
  fight(state, attacker, target);
};

/** Combat : blessures à la cible, puis réplique d'une carte attaquée (avec son ATK). */
function fight(state: GameState, attacker: Attacker, target: Target) {
  const me = state.active;
  const byHero = attacker === HERO_ATTACKER;
  const name = attackerName(state, attacker);
  const power = byHero ? heroAttackOf(state, me) : attackOf(state, attacker);
  const source = byHero ? null : attacker;
  const atkRef = byHero ? `h${me}` : attacker;
  const prevDepth = state.logDepth ?? 0;
  if (target.kind === 'hero') {
    log(state, me, 'attack', `⚔ ${name} (${power} ATK) attaque le Héros de ${state.players[target.player].name}.`, { refs: [atkRef, `h${target.player}`] });
    state.logDepth = prevDepth + 1;
    dealDamage(state, target, power, { by: me, source, combat: true, reason: name });
  } else {
    const defender = target.uid;
    const riposte = canRiposte(state, defender, attacker);
    log(state, me, 'attack', `⚔ ${name} (${power} ATK) attaque ${defOf(state, defender).name} (${attackOf(state, defender)} ATK / ${healthOf(state, defender)} PV)${riposte ? ', qui réplique' : ', sans riposte'}.`, { refs: [atkRef, defender] });
    state.logDepth = prevDepth + 1;
    let back = riposte ? attackOf(state, defender) : 0;
    dealDamage(state, target, power, { by: me, source, combat: true, reason: name });
    if (riposte) {
      // Edwin, général des armées : lorsqu'il attaque, il prévient une blessure.
      if (byHero && heroDefOf(state, me)?.id === 'custom-1791480214686' && back > 0) { back -= 1; log(state, me, 'attack', 'Edwin prévient une blessure.'); }
      if (byHero) dealDamage(state, { kind: 'hero', player: me }, back, { by: other(me), source: defender, combat: true, reason: `${defOf(state, defender).name} réplique` });
      else dealDamage(state, { kind: 'card', uid: attacker }, back, { by: other(me), source: defender, combat: true, reason: `${defOf(state, defender).name} réplique` });
    }
  }
  state.logDepth = prevDepth;
  // Une arme perd 1 point de durabilité à chaque attaque du Héros.
  if (byHero) for (const uid of weaponsOf(state, me)) if (attackOf(state, uid) > 0) state.cards[uid].damage += 1;
  checkDeaths(state, { attacker, player: me, defender: target.kind === 'card' ? target.uid : undefined });
  // Ceux qui survivent au combat (Coureur des toits).
  for (const uid of [attacker, target.kind === 'card' ? target.uid : null]) {
    if (uid && uid !== HERO_ATTACKER && state.cards[uid]?.zone === 'board') emit(state, { type: 'fought', player: state.cards[uid].owner, uid, defId: state.cards[uid].defId });
  }
}

/** Fin du tour : bonus « jusqu'à la fin du tour » retirés, Vigueur et Maniel se redressent. */
function endOfTurnCleanup(state: GameState, me: PlayerIndex) {
  const p = state.players[me];
  // Héros de la Dame : il quitte l'Imagination et revient épuisé dans la Réalité.
  for (const uid of [...p.mana]) {
    const card = state.cards[uid];
    if (card.backToRealityTurn !== undefined && card.backToRealityTurn <= state.turn) {
      card.backToRealityTurn = undefined;
      if (boardUsed(state, me) >= RULES.boardSlots) { moveTo(state, card, 'discard'); log(state, me, 'play', `Terrain plein : ${defOf(state, uid).name} part à la défausse.`); continue; }
      moveTo(state, card, 'board');
      card.exhausted = true;
      log(state, me, 'play', `${defOf(state, uid).name} revient épuisé dans la Réalité.`);
    }
  }
  p.heroAttackBonus = 0;
  for (const card of Object.values(state.cards)) {
    card.mods = card.mods.filter(m => m.until > state.turn);
    // Fin du tour : les Personnages se soignent de leurs blessures (pas les armes : leur usure reste).
    if (card.zone === 'board' && card.damage > 0 && isAlly(state, card.uid)) card.damage = 0;
    if (card.zone === 'board' && card.owner === me && (hasKeyword(state, card.uid, 'Vigueur') || card.untapAtEnd)) {
      card.exhausted = false;
      card.untapAtEnd = false;
    }
  }
  for (const pl of state.players) pl.spireWatch = pl.spireWatch.filter(w => w.until > state.turn);
}

/** Début de tour : tout se redresse (sauf « ne se redresse pas ») ; à partir du 2e tour, la Spire monte de 1 et on pioche 2 cartes. */
function startTurn(state: GameState, player: PlayerIndex) {
  state.turn += 1;
  state.active = player;
  const p = state.players[player];
  for (const uid of [...p.board, ...p.mana]) {
    const card = state.cards[uid];
    if (card.skipUntap) card.skipUntap = false;
    else card.exhausted = false;
    if (card.corrupted && card.corrupted.until < state.turn) card.corrupted = null;
  }
  p.heroExhausted = false;
  if (p.turnsPlayed > 0) {
    changeSpire(state, player, 1, 'début du tour');
    drawCards(state, player, RULES.drawPerTurn);
  } else {
    const n = RULES.firstTurnDraw[player === state.firstPlayer ? 0 : 1];
    if (n > 0) drawCards(state, player, n);
  }
  p.turnsPlayed += 1;
  log(state, player, 'turn', `Tour ${state.turn} — ${p.name} (Spire ${p.spire}).`);
  emit(state, { type: 'turnStart', player });
}

export const heroTarget = (player: PlayerIndex): Target => ({ kind: 'hero', player });
export const cardTarget = (uid: string): Target => ({ kind: 'card', uid });
