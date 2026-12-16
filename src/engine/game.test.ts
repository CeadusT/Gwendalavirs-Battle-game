import { describe, expect, it } from 'vitest';
import { applyAction, cannotTargetReason, createGame, defOf, healthOf, interceptorsOf, manaAvailable } from './game';
import { normalizeCard, parseDeckFile, DECK_FILE_FORMAT } from './cards';
import type { Action, CardDef, DeckList, GameState, PlayerIndex } from './types';
import { HERO_ATTACKER } from './types';
import { RULES } from './rules';

const card = (raw: Partial<CardDef> & { id: string; name: string; type: string }) => normalizeCard({ set: 'Test', color: 'Vert', ...raw });
const hero = card({ id: 'h', name: 'Héros', type: 'Héros', health: 20 });
const filler = card({ id: 'f', name: 'Croquis', type: 'Dessin', spire: 0 });
const legend = (n: number) => card({ id: `L${n}`, name: `Légendaire ${n}`, type: 'Dessin légendaire', rarity: 'Légendaire', spire: 6 });
const deckOf = (cards: { card: CardDef; quantity: number }[], withLegends = true): DeckList => ({
  name: 'Test', hero,
  cards: [...cards, { card: filler, quantity: 30 }, ...(withLegends ? [1, 2, 3].map(n => ({ card: legend(n), quantity: 1 })) : [])],
});

function act(state: GameState, action: Action): GameState {
  const r = applyAction(state, action);
  if (r.error) throw new Error(r.error);
  return r.state;
}

/** Partie lancée, mulligans passés. */
function start(decks: [DeckList, DeckList] = [deckOf([]), deckOf([])]): GameState {
  let s = createGame({ decks, names: ['Alice', 'Bob'], seed: 42, firstPlayer: 0 });
  s = act(s, { type: 'MULLIGAN', player: 0, uids: [] });
  return act(s, { type: 'MULLIGAN', player: 1, uids: [] });
}

/** Met une carte du deck dans la main d'un joueur. */
function give(s: GameState, player: PlayerIndex, name: string): [GameState, string] {
  const inHand = Object.values(s.cards).find(c => c.owner === player && c.zone === 'hand' && defOf(s, c.uid).name === name);
  if (inHand) return [s, inHand.uid];
  const uid = Object.values(s.cards).find(c => c.owner === player && c.zone === 'deck' && defOf(s, c.uid).name === name)!.uid;
  return [act(s, { type: 'MOVE', uid, to: 'hand' }), uid];
}
const endTurn = (s: GameState) => act(s, { type: 'END_TURN', discard: s.players[s.active].hand.slice(RULES.handLimit) });

describe('début de partie', () => {
  it('3 cartes chacun (mulligan à 3), Spire 0 pour les deux joueurs', () => {
    const s = createGame({ decks: [deckOf([]), deckOf([])], names: ['A', 'B'], seed: 1, firstPlayer: 0 });
    expect(s.phase).toBe('mulligan');
    expect(s.players[0].hand).toHaveLength(3);
    expect(s.players[1].hand).toHaveLength(3);
    expect(s.players[0].spire).toBe(0);
    expect(s.players[1].spire).toBe(0);
  });

  it('les 3 légendaires sont la mana ; il en manque ? des cartes « Volonté » complètent', () => {
    const s = createGame({ decks: [deckOf([]), deckOf([], false)], names: ['A', 'B'], seed: 1 });
    expect(s.players[0].mana.map(u => defOf(s, u).name)).toEqual(['Légendaire 1', 'Légendaire 2', 'Légendaire 3']);
    expect(s.players[1].mana.map(u => defOf(s, u).name)).toEqual(['Volonté', 'Volonté', 'Volonté']);
    expect(s.players[0].deck.some(u => defOf(s, u).name.startsWith('Légendaire'))).toBe(false);
  });

  it('mulligan : jusqu’à 3 cartes changées, la main garde sa taille', () => {
    let s = createGame({ decks: [deckOf([]), deckOf([])], names: ['A', 'B'], seed: 7, firstPlayer: 0 });
    const deckBefore = s.players[0].deck.length;
    expect(applyAction(s, { type: 'MULLIGAN', player: 0, uids: s.players[0].hand.concat(s.players[0].deck.slice(0, 1)) }).error).toBeTruthy();
    s = act(s, { type: 'MULLIGAN', player: 0, uids: s.players[0].hand.slice(0, 2) });
    expect(s.players[0].hand).toHaveLength(3);
    expect(s.players[0].deck).toHaveLength(deckBefore);
    expect(s.phase).toBe('mulligan');
    s = act(s, { type: 'MULLIGAN', player: 1, uids: [] });
    expect(s.phase).toBe('playing');
    expect(s.active).toBe(0);
  });
});

describe('tours', () => {
  it('premier tour : rien pour le premier joueur, 2 cartes pour le second ; puis +1 Spire et 2 cartes', () => {
    let s = start();
    expect(s.players[0].hand).toHaveLength(3);
    s = endTurn(s);
    expect(s.players[1].hand).toHaveLength(5);
    expect(s.players[1].spire).toBe(0); // le second joueur ne monte pas à son premier tour
    s = endTurn(s);
    expect(s.players[0].hand).toHaveLength(5);
    expect(s.players[0].spire).toBe(1);
  });

  it('main limitée à 6 en fin de tour (cartes revenues en main par un effet)', () => {
    let s = start();
    // La pioche s'arrête à 6 : ici des cartes reviennent en main autrement (renvoi en main).
    for (let i = 0; i < 4; i++) s = act(s, { type: 'MOVE', uid: s.players[0].deck[s.players[0].deck.length - 1], to: 'hand' });
    expect(applyAction(s, { type: 'END_TURN' }).error).toMatch(/défausse 1 carte/);
    s = act(s, { type: 'END_TURN', discard: [s.players[0].hand[0]] });
    expect(s.players[0].hand).toHaveLength(6);
  });

  it('la Spire plafonne à 6', () => {
    let s = start([deckOf([], false), deckOf([], false)]); // sans légendaires : pas d'Ultime obligatoire
    for (let i = 0; i < 20; i++) s = endTurn(s);
    expect(s.players[0].spire).toBe(6);
  });

  it('à la Spire 6, jouer un Ultime est obligatoire avant de finir son tour', () => {
    let s = start();
    s = structuredClone(s);
    s.players[0].spire = 6;
    expect(applyAction(s, { type: 'END_TURN' }).error).toMatch(/Ultime/);
    s = act(s, { type: 'ULTIMATE', uid: s.players[0].mana[0] });
    expect(applyAction(s, { type: 'END_TURN' }).error).toBeUndefined();
  });

  it('main pleine : on ne pioche pas, les cartes restent dans le deck', () => {
    let s = start();
    s = structuredClone(s);
    while (s.players[1].hand.length < RULES.handLimit) s = act(s, { type: 'MOVE', uid: s.players[1].deck[s.players[1].deck.length - 1], to: 'hand' });
    const deck = s.players[1].deck.length;
    s = endTurn(s); // tour de Bob : il devrait piocher 2
    expect(s.players[1].hand).toHaveLength(RULES.handLimit);
    expect(s.players[1].deck).toHaveLength(deck);
  });

  it('pas de soin au-delà des PV de départ', () => {
    let s = start();
    s = act(s, { type: 'ADJUST', target: { kind: 'hero', player: 0 }, stat: 'damage', delta: -5 });
    expect(s.players[0].heroHealth).toBe(s.players[0].heroMaxHealth);
  });
});

describe('mana', () => {
  const golem = card({ id: 'g', name: 'Golem', type: 'Personnage', spire: 2, attack: 3, health: 3 });
  const geant = card({ id: 'G', name: 'Géant', type: 'Personnage', spire: 3, attack: 5, health: 5 });

  it('jouer une carte engage autant de cartes de mana que son coût ; tout se redresse au tour suivant', () => {
    let s = start([deckOf([{ card: golem, quantity: 2 }, { card: geant, quantity: 1 }]), deckOf([])]);
    let uid: string;
    [s, uid] = give(s, 0, 'Golem');
    s = act(s, { type: 'PLAY_CARD', uid });
    expect(manaAvailable(s, 0)).toBe(1);
    [s, uid] = give(s, 0, 'Géant');
    expect(applyAction(s, { type: 'PLAY_CARD', uid }).error).toMatch(/Pas assez de volonté/);
    s = endTurn(endTurn(s));
    expect(manaAvailable(s, 0)).toBe(3);
  });

  it('carte rapide jouable pendant le tour adverse, les autres non', () => {
    const eclair = card({ id: 'e', name: 'Éclair', type: 'Dessin', spire: 1, text: '<b>Instantané</b>. Inflige 2 blessures.' });
    let s = start([deckOf([]), deckOf([{ card: eclair, quantity: 1 }, { card: golem, quantity: 1 }])]);
    let quick: string, slow: string;
    [s, quick] = give(s, 1, 'Éclair');
    [s, slow] = give(s, 1, 'Golem');
    expect(applyAction(s, { type: 'PLAY_CARD', uid: slow }).error).toMatch(/pas ton tour/);
    s = act(s, { type: 'PLAY_CARD', uid: quick });
    expect(manaAvailable(s, 1)).toBe(2);
  });

  it('Ultime : une légendaire de mana à la Spire 6, puis face cachée (toujours de la mana)', () => {
    let s = start();
    const leg = s.players[0].mana[0];
    expect(applyAction(s, { type: 'ULTIMATE', uid: leg }).error).toMatch(/Spire 6/);
    s = act(s, { type: 'ADJUST', target: { kind: 'hero', player: 0 }, stat: 'spire', delta: 6 });
    s = act(s, { type: 'ULTIMATE', uid: leg });
    expect(s.cards[leg].flipped).toBe(true);
    expect(s.cards[leg].zone).toBe('mana');
    expect(s.players[0].spire).toBe(RULES.spireAfterUltimate ?? 6);
    s = act(s, { type: 'ADJUST', target: { kind: 'hero', player: 0 }, stat: 'spire', delta: 6 });
    expect(applyAction(s, { type: 'ULTIMATE', uid: leg }).error).toMatch(/déjà été joué/);
  });
});

describe('terrain', () => {
  const pion = card({ id: 'p', name: 'Pion', type: 'Personnage', spire: 0, attack: 1, health: 1 });
  it('6 emplacements maximum', () => {
    let s = start([deckOf([{ card: pion, quantity: 7 }]), deckOf([])]);
    for (let i = 0; i < 6; i++) {
      let uid: string;
      [s, uid] = give(s, 0, 'Pion');
      s = act(s, { type: 'PLAY_CARD', uid });
    }
    const [s2, uid] = give(s, 0, 'Pion');
    expect(applyAction(s2, { type: 'PLAY_CARD', uid }).error).toMatch(/plein/);
  });
});

describe('combat', () => {
  const loup = card({ id: 'l', name: 'Loup', type: 'Personnage', spire: 0, attack: 2, health: 3 });
  const garde = card({ id: 'gd', name: 'Garde', type: 'Personnage', spire: 0, attack: 1, health: 4, text: '<b>Interception</b>.' });

  function setup(): [GameState, string, string] {
    let s = start([deckOf([{ card: loup, quantity: 1 }]), deckOf([{ card: loup, quantity: 1 }])]);
    let a: string, b: string;
    [s, a] = give(s, 0, 'Loup');
    s = act(s, { type: 'PLAY_CARD', uid: a });
    expect(applyAction(s, { type: 'ATTACK', attacker: a, target: { kind: 'hero', player: 1 } }).error).toMatch(/vient d’arriver/);
    s = endTurn(s);
    [s, b] = give(s, 1, 'Loup');
    s = act(s, { type: 'PLAY_CARD', uid: b });
    s = endTurn(s);
    return [s, a, b];
  }

  it('on ne peut attaquer qu’une carte engagée ; le Héros, toujours', () => {
    let [s, a, b] = setup();
    expect(cannotTargetReason(s, { kind: 'card', uid: b })).toMatch(/redressée/);
    s = act(s, { type: 'ATTACK', attacker: a, target: { kind: 'hero', player: 1 } });
    expect(s.players[1].heroHealth).toBe(18);
    expect(s.cards[a].exhausted).toBe(true);
  });

  it('la carte attaquée réplique avec son ATK', () => {
    let [s, a, b] = setup();
    s = act(s, { type: 'TAP', target: { kind: 'card', uid: b }, mode: 'engage' });
    s = act(s, { type: 'ATTACK', attacker: a, target: { kind: 'card', uid: b } });
    expect(healthOf(s, b)).toBe(1);
    expect(healthOf(s, a)).toBe(1);
  });

  it('Interception : le défenseur peut rediriger l’attaque visant son Héros', () => {
    let s = start([deckOf([{ card: loup, quantity: 1 }]), deckOf([{ card: garde, quantity: 1 }])]);
    let a: string, g: string;
    [s, a] = give(s, 0, 'Loup');
    s = act(s, { type: 'PLAY_CARD', uid: a });
    s = endTurn(s);
    [s, g] = give(s, 1, 'Garde');
    s = act(s, { type: 'PLAY_CARD', uid: g });
    s = endTurn(s);
    expect(interceptorsOf(s, 1)).toEqual([g]);
    s = act(s, { type: 'ATTACK', attacker: a, target: { kind: 'hero', player: 1 } });
    expect(s.pending?.kind).toBe('intercept');
    expect(applyAction(s, { type: 'END_TURN' }).error).toBeTruthy();
    s = act(s, { type: 'INTERCEPT', uid: g });
    expect(s.pending).toBeNull();
    expect(s.players[1].heroHealth).toBe(20);
    expect(healthOf(s, g)).toBe(2);
    expect(healthOf(s, a)).toBe(2);
    expect(s.cards[g].exhausted).toBe(true);
  });

  it('sans interception, le Héros prend les blessures', () => {
    let s = start([deckOf([{ card: loup, quantity: 1 }]), deckOf([{ card: garde, quantity: 1 }])]);
    let a: string, g: string;
    [s, a] = give(s, 0, 'Loup');
    s = act(s, { type: 'PLAY_CARD', uid: a });
    s = endTurn(s);
    [s, g] = give(s, 1, 'Garde');
    s = act(s, { type: 'PLAY_CARD', uid: g });
    s = endTurn(s);
    s = act(s, { type: 'ATTACK', attacker: a, target: { kind: 'hero', player: 1 } });
    s = act(s, { type: 'INTERCEPT', uid: null });
    expect(s.players[1].heroHealth).toBe(18);
  });

  it('le Héros attaque avec son ATK, puis s’engage ; il perd à 0 PV', () => {
    const fort = card({ id: 'hf', name: 'Héros fort', type: 'Héros', health: 20, attack: 3 });
    let s = start([{ ...deckOf([]), hero: fort }, deckOf([])]);
    s = act(s, { type: 'ATTACK', attacker: HERO_ATTACKER, target: { kind: 'hero', player: 1 } });
    expect(s.players[1].heroHealth).toBe(17);
    expect(s.players[0].heroExhausted).toBe(true);
    s = act(s, { type: 'ADJUST', target: { kind: 'hero', player: 1 }, stat: 'damage', delta: 17 });
    expect(s.phase).toBe('over');
    expect(s.winner).toBe(0);
  });
});

describe('fichier deck', () => {
  it('lit un export du deckbuilder, Réaction comprise', () => {
    const deck = parseDeckFile({ format: DECK_FILE_FORMAT, version: 1, name: 'Mon deck', hero: { id: 'h', name: 'H', type: 'Héros', health: 25 }, cards: [{ card: { id: 'a', name: 'A', type: 'Personnage', reaction: 2 }, quantity: 3 }] });
    expect(deck.hero?.health).toBe(25);
    expect(deck.cards[0].quantity).toBe(3);
    expect(deck.cards[0].card.reaction).toBe(2);
  });
});
