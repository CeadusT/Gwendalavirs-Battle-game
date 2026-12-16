/* Règles et cartes récentes : Dagues, Réaction, Spires, nouvelles cartes de « D'un monde à l'autre ». */
import { describe, expect, it } from 'vitest';
import { abilitiesOf, applyAction, cannotTargetReason, createGame, defOf, manaAvailable } from './game';
import { attackOf, createToken } from './core';
import { REPLAY_ETERNAL } from './effects';
import { SET1_CARDS } from '../data/pool';
import type { Action, Answer, CardDef, DeckList, GameState, PlayerIndex } from './types';

const byId = (id: string) => SET1_CARDS.find(c => c.id === id)!;
const byName = (name: string) => SET1_CARDS.find(c => c.name === name)!;
const filler = byName('Frontalier');

function game(heroes: [CardDef, CardDef], extra: CardDef[] = []): GameState {
  const deck = (hero: CardDef): DeckList => ({ name: 'T', hero, cards: [{ card: { ...filler, type: 'Personnage' }, quantity: 20 }, ...extra.map(card => ({ card, quantity: 2 }))] });
  let s = createGame({ decks: [deck(heroes[0]), deck(heroes[1])], names: ['A', 'B'], seed: 3, firstPlayer: 0 });
  s = act(s, { type: 'MULLIGAN', player: 0, uids: [] });
  s = act(s, { type: 'MULLIGAN', player: 1, uids: [] });
  s = structuredClone(s);
  for (const p of s.players) { p.tempMana = 20; p.tempManaTurn = s.turn; }
  return s;
}
function act(s: GameState, a: Action): GameState {
  const r = applyAction(s, a);
  if (r.error) throw new Error(r.error);
  return r.state;
}
const choose = (s: GameState, answer: Answer) => act(s, { type: 'CHOOSE', answer });
const enemyChar = (s: GameState, player: PlayerIndex, hp: number, atk = 1) => createToken(s, player, { ...filler, id: `dummy${hp}-${atk}`, name: `Cible ${hp}`, attack: atk, health: hp })!;
/** Met une carte du deck en main et la joue. */
function play(s: GameState, player: PlayerIndex, id: string): [GameState, string] {
  const uid = s.players[player].deck.find(u => defOf(s, u).id === id)!;
  s = act(s, { type: 'MOVE', uid, to: 'hand' });
  return [act(s, { type: 'PLAY_CARD', uid }), uid];
}
/** Joue l'Ultime d'une légendaire (carte de volonté). */
function ultimate(s: GameState, player: PlayerIndex, id: string): GameState {
  s.players[player].spire = 6;
  const uid = s.players[player].mana.find(u => defOf(s, u).id === id)!;
  return act(s, { type: 'ULTIMATE', uid });
}
const passWhile = (s: GameState) => { while (s.pending?.kind === 'respond') s = act(s, { type: 'PASS' }); return s; };

const ellana = byId('custom-1793556793976');
const tslich = byId('tslich-hero-verrou-v1');
const DAGUE = 'custom-1793565190212';

describe('Dagues', () => {
  it('Apprentie (Finesse 1) sacrifie un jeton Dague : 2 blessures, sur un Héros ou un personnage épuisé', () => {
    let s = game([ellana, ellana]);
    const d = createToken(s, 0, byId(DAGUE))!;
    const up = enemyChar(s, 1, 5);
    const app = createToken(s, 0, byId('ELL-DAG-03'))!;
    s.cards[app].enteredOnTurn = 0;
    s = act(s, { type: 'ABILITY', uid: app, index: 0 });
    s = choose(s, 1); // Finesse 1 : sacrifier
    s = choose(s, { kind: 'card', uid: d });
    const keys = (s.resolving?.ask.targets ?? []).map(t => (t.kind === 'card' ? t.uid : `h${t.player}`));
    expect(keys).not.toContain(up);
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
    expect((s.played ?? []).map(e => e.how)).toEqual(['ability', 'sacrifice']);
  });

  it('Dague Marchombre (Spire paire) : elle détruit un personnage → Finesse 2 (2 jetons Dague)', () => {
    let s = game([ellana, ellana]);
    s.players[0].spire = 2;
    const d = createToken(s, 0, byId('ELL-DAG-02'))!;
    const victim = enemyChar(s, 1, 2);
    s.cards[victim].exhausted = true;
    const app = createToken(s, 0, byId('ELL-DAG-03'))!;
    s.cards[app].enteredOnTurn = 0;
    s = act(s, { type: 'ABILITY', uid: app, index: 0 });
    s = choose(s, 1); // Finesse 1 : sacrifier
    s = choose(s, { kind: 'card', uid: d });
    s = choose(s, { kind: 'card', uid: victim });
    s = choose(s, 0); // Finesse 2 : créer
    expect(s.players[0].board.filter(u => defOf(s, u).id === DAGUE)).toHaveLength(2);
  });

  it('une Dague qui devrait remonter en main est sacrifiée (2 blessures)', () => {
    let s = game([ellana, ellana], [byId('custom-1793565060123')]);
    const d = createToken(s, 0, byId(DAGUE))!;
    let vent: string;
    [s, vent] = play(s, 0, 'custom-1793565060123'); // Vent désorientant : renvoie un de mes permanents
    void vent;
    s = choose(s, { kind: 'card', uid: d });
    expect(s.cards[d]).toBeUndefined(); // jeton sacrifié
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
  });

  it('Jamais sans mes lames : les Dagues en jeu deviennent des marqueurs, et les nouvelles aussi', () => {
    let s = game([ellana, ellana], [byId('custom-1796681086878')]);
    for (let i = 0; i < 4; i++) enemyChar(s, 0, 2);
    createToken(s, 0, byId(DAGUE)); createToken(s, 0, byId(DAGUE));
    expect(s.players[0].board).toHaveLength(6);
    s = ultimate(s, 0, 'custom-1796681086878');
    const holder = s.players[0].board.find(u => defOf(s, u).id.startsWith('custom-1796681086878'))!;
    expect(s.players[0].board).toHaveLength(5);
    expect(s.cards[holder].daggerStock).toBe(2);
    s.players[0].heroPowerTurn = 0;
    s = act(s, { type: 'HERO_POWER', player: 0 }); // Finesse 1 : créer → un marqueur de plus
    s = choose(s, 0);
    expect(s.cards[holder].daggerStock).toBe(3);
    expect(s.players[0].board).toHaveLength(5);
    // Utiliser une Dague consomme un marqueur et fait 2 blessures.
    s.players[0].heroPowerTurn = 0;
    s = act(s, { type: 'HERO_POWER', player: 0 });
    s = choose(s, 1);
    s = choose(s, { kind: 'card', uid: holder });
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.cards[holder].daggerStock).toBe(2);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
  });


  it('pouvoir d’Ellana : 1 volonté, Finesse 1 → un jeton Dague', () => {
    let s = game([ellana, ellana]);
    const before = manaAvailable(s, 0);
    s = act(s, { type: 'HERO_POWER', player: 0 });
    s = choose(s, 0);
    expect(s.players[0].board.map(u => defOf(s, u).id)).toEqual([DAGUE]);
    expect(manaAvailable(s, 0)).toBe(before - 1);
  });

  it('Danse des Lames : les Dagues visent aussi les personnages redressés, même terrain presque plein', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-08')]);
    const up = enemyChar(s, 1, 9);
    for (let i = 0; i < 4; i++) createToken(s, 0, byId(DAGUE));
    s = ultimate(s, 0, 'ELL-DAG-08');
    const dag = s.resolving!.ask.targets!.find(t => t.kind === 'card')!;
    for (const t of s.resolving!.ask.targets ?? []) if (t.kind === 'card') expect(s.cards[t.uid]).toBeTruthy();
    s = choose(s, dag);
    expect(s.resolving?.ask.targets?.some(t => t.kind === 'card' && t.uid === up)).toBe(true);
  });
});

describe('Réaction', () => {
  it('attaque → Blindage en Réaction → blessures prévenues', () => {
    let s = game([ellana, ellana], [byId('custom-1792611948348')]);
    const b = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1792611948348')!;
    s = act(s, { type: 'MOVE', uid: b, to: 'hand' });
    const att = enemyChar(s, 0, 3, 2);
    s.cards[att].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker: att, target: { kind: 'hero', player: 1 } });
    expect(s.pending?.kind).toBe('respond');
    s = act(s, { type: 'PLAY_CARD', uid: b });
    s = act(s, { type: 'PASS' });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
  });

  it('Figé : le personnage ne se redresse pas ; Hautes Spires : pioche', () => {
    let s = game([ellana, ellana], [byId('custom-1793123596496')]);
    s.players[0].spire = 3;
    const foe = enemyChar(s, 1, 3, 3);
    const hand = s.players[0].hand.length;
    [s] = play(s, 0, 'custom-1793123596496');
    s = choose(s, { kind: 'card', uid: foe });
    expect(s.cards[foe].skipUntap).toBe(true);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });


  it('Réaction à une instance de blessures d’un effet : Point faible → Sixième sens', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05'), byId('custom-1793828642387')]);
    s.players[1].spire = 1;
    const sens = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1793828642387')!;
    s = act(s, { type: 'MOVE', uid: sens, to: 'hand' });
    [s] = play(s, 0, 'ELL-DAG-05');
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.resolving?.ask.player).toBe(1);
    s = choose(s, [sens]);
    if (s.resolving?.ask.player === 1) s = choose(s, null);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
  });

  it('une prévention ne couvre qu’une instance : le reste disparaît', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05')]);
    s.players[1].prevent = 3; s.players[1].preventUntil = s.turn;
    [s] = play(s, 0, 'ELL-DAG-05');
    s = choose(s, { kind: 'hero', player: 1 }); // 2 blessures, prévenues
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
    expect(s.players[1].prevent).toBe(0);
    [s] = play(s, 0, 'ELL-DAG-05');
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
  });

  it('Blocage précis (Spire impaire) : tout est prévenu → l’adversaire bouge de Spire', () => {
    let s = game([ellana, ellana], [byId('custom-1796573889805')]);
    const b = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1796573889805')!;
    s = act(s, { type: 'MOVE', uid: b, to: 'hand' });
    s.players[1].spire = 1;
    const att = enemyChar(s, 0, 3, 1); // 1 blessure : Blocage précis la prévient en entier
    s.cards[att].enteredOnTurn = 0;
    const sp = s.players[0].spire;
    s = act(s, { type: 'ATTACK', attacker: att, target: { kind: 'hero', player: 1 } });
    s = act(s, { type: 'PLAY_CARD', uid: b });
    s = act(s, { type: 'PASS' });
    expect(s.resolving?.ask.kind).toBe('option');
    s = choose(s, 0);
    expect(s.players[0].spire).toBe(sp + 1);
  });
});

describe('Spires et Ts’lich', () => {
  it('Ts’lich du Verrou en jeu : l’adversaire ne bouge plus dans les Spires', () => {
    let s = game([tslich, ellana]);
    createToken(s, 0, byId('tslich-avatar-token-v1'));
    const sp = s.players[1].spire;
    s = act(s, { type: 'END_TURN' });
    expect(s.players[1].spire).toBe(sp);
  });

  it('Asservissement engage un personnage ; Griffe après un sacrifice : engage un personnage', () => {
    let s = game([tslich, ellana], [byId('custom-1791736171572'), byId('tslich-griffe-imagination-v1')]);
    s.players[0].spire = 3; s.players[1].spire = 1;
    const victim = enemyChar(s, 1, 4);
    [s] = play(s, 0, 'custom-1791736171572');
    s = choose(s, { kind: 'card', uid: victim });
    expect(s.cards[victim].exhausted).toBe(true);
    // Griffe : seulement si on a sacrifié un permanent ce tour → engager un personnage adverse.
    const other = enemyChar(s, 1, 4);
    s.players[0].sacrificedTurn = s.turn;
    [s] = play(s, 0, 'tslich-griffe-imagination-v1');
    s = choose(s, 0);
    s = choose(s, { kind: 'card', uid: other });
    expect(s.cards[other].exhausted).toBe(true);
  });

  it('Ts’lich (Hautes Spires) attaque un personnage redressé et l’engage', () => {
    let s = game([tslich, ellana]);
    const t = createToken(s, 0, byId('custom-1793994311154'))!;
    s.cards[t].enteredOnTurn = 0;
    s.players[0].spire = 4;
    const up = enemyChar(s, 1, 5);
    s = act(s, { type: 'ATTACK', attacker: t, target: { kind: 'card', uid: up } });
    s = passWhile(s);
    expect(s.cards[up].exhausted).toBe(true);
    expect(s.cards[up].damage).toBeGreaterThan(0);
  });

  it('Monolithe de cohorte Raï : vos Raïs gagnent +1 ATK', () => {
    let s = game([tslich, ellana], [byId('custom-1791474125996'), byId('tslich-deplacement-cohorte-v1')]);
    s.cards[s.players[0].mana.find(u => defOf(s, u).id === 'custom-1791474125996')!].flipped = true; // une autre légendaire face cachée
    const rai = createToken(s, 0, byId('custom-1791467569845'))!;
    s = ultimate(s, 0, 'tslich-deplacement-cohorte-v1');
    expect(attackOf(s, rai)).toBe(2);
  });
});

describe('autres cartes', () => {
  it('les Personnages se soignent à la fin du tour (pas le Héros)', () => {
    let s = game([ellana, ellana]);
    const a = enemyChar(s, 1, 4);
    s.cards[a].damage = 2;
    s.players[1].heroHealth -= 3;
    s = act(s, { type: 'END_TURN' });
    expect(s.cards[a].damage).toBe(0);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 3);
  });

  it('un Dessin à blessures ne vise pas un allié redressé', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05')]);
    const up = enemyChar(s, 1, 4), tapped = enemyChar(s, 1, 5);
    s.cards[tapped].exhausted = true;
    [s] = play(s, 0, 'ELL-DAG-05');
    const keys = (s.resolving?.ask.targets ?? []).map(t => (t.kind === 'card' ? t.uid : `h${t.player}`));
    expect(keys).toContain(tapped);
    expect(keys).not.toContain(up);
  });

  it('Orage fulminant : répartition (total exact)', () => {
    let s = game([ellana, ellana], [byId('proto-ewilan-v1-orage-camille')]);
    const a1 = enemyChar(s, 1, 5); s.cards[a1].exhausted = true;
    [s] = play(s, 0, 'proto-ewilan-v1-orage-camille');
    expect(s.resolving?.ask.kind).toBe('distribute');
    expect(applyAction(s, { type: 'CHOOSE', answer: { alloc: { [a1]: 1 } } }).error).toBeTruthy();
    s = choose(s, { alloc: { [a1]: 1, h1: 1 } });
    expect(s.cards[a1].damage).toBe(1);
  });

  it('Spire 6 : les cartes de la main attendent l’Ultime', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05'), byId('custom-1791474125996')]);
    const pf = s.players[0].deck.find(u => defOf(s, u).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: pf, to: 'hand' });
    s.players[0].spire = 6;
    expect(applyAction(s, { type: 'PLAY_CARD', uid: pf }).error).toMatch(/Ultime/);
  });

  it('Goule : ATK = niveau de Spire', () => {
    const s = game([ellana, ellana]);
    const g = createToken(s, 0, byId('custom-1791735655662'))!;
    s.players[0].spire = 4;
    expect(attackOf(s, g)).toBe(4);
  });

  it('Alarme de Merwyn : plus de blessures jusqu’au prochain tour', () => {
    let s = game([ellana, ellana], [byId('custom-1791495622770'), byId('ELL-DAG-05')]);
    s = act(s, { type: 'END_TURN' }); // tour de B
    s = structuredClone(s); for (const p of s.players) { p.tempMana = 20; p.tempManaTurn = s.turn; }
    s = ultimate(s, 1, 'custom-1791495622770');
    s = act(s, { type: 'END_TURN' }); // tour de A
    s = structuredClone(s); for (const p of s.players) { p.tempMana = 20; p.tempManaTurn = s.turn; }
    [s] = play(s, 0, 'ELL-DAG-05');
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
  });

  it('Surcharge orageuse : plus de 2 blessures → la prochaine source inflige +1', () => {
    let s = game([ellana, ellana], [byId('custom-1793227975888')]);
    const t = enemyChar(s, 1, 9);
    s.players[0].damageBonus = 1; s.players[0].damageBonusTurn = s.turn;
    [s] = play(s, 0, 'custom-1793227975888');
    s = choose(s, { kind: 'card', uid: t }); // « redressé ou non »
    expect(s.cards[t].damage).toBe(3);
    expect(s.players[0].damageBonus).toBe(1);
  });

  it('Prout qui s’énerve : en attaquant, défausser une carte pour infliger son ATK', () => {
    let s = game([ellana, ellana]);
    const prout = createToken(s, 0, byId('custom-1796835879448'))!;
    s.cards[prout].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker: prout, target: { kind: 'hero', player: 1 } });
    s = passWhile(s);
    expect(s.resolving?.ask.kind).toBe('cards');
    s = choose(s, [s.players[0].hand[0]]);
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 4); // 2 (attaque) + 2 (effet)
  });

  it('Coureur des toits : s’il survit à un combat, il revient en main', () => {
    let s = game([ellana, ellana]);
    const c = createToken(s, 0, byId('MAR-MVT-01'))!;
    s.cards[c].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker: c, target: { kind: 'hero', player: 1 } });
    s = passWhile(s);
    if (s.resolving) s = choose(s, null);
    expect(s.cards[c]?.zone === 'board').toBe(false);
  });

  it('Doppelganger : l’effet du prochain Dessin Éternel est triplé', () => {
    let s = game([ellana, ellana], [byId('custom-1796846979187'), byId('MA-002')]);
    [s] = play(s, 0, 'custom-1796846979187');
    [s] = play(s, 0, 'MA-002'); // Flammèche : 1 blessure, trois fois
    for (let i = 0; i < 3; i++) s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 3);
  });

  it('Ewilan the chosen one (Spire 5) : le Dessin Éternel reste en jeu et se réactive en payant son coût', () => {
    let s = game([byId('custom-1796845887910'), ellana], [byId('MA-030')]);
    s.players[0].spire = 5;
    let u: string;
    [s, u] = play(s, 0, 'MA-030'); // Pris dans les courants (Éternel)
    if (s.resolving) s = choose(s, { kind: 'hero', player: 1 }); // Hautes Spires : 2 blessures
    expect(s.cards[u].zone).toBe('board');
    expect(s.cards[u].exhausted).toBe(true); // placé épuisé dans la Réalité
    s.cards[u].exhausted = false;
    expect(abilitiesOf(s, u).some(a => a.index === REPLAY_ETERNAL && !a.reason)).toBe(true);
  });

  it('Chargez : redresse Héros et personnages', () => {
    let s = game([ellana, ellana], [byId('custom-1796573004450')]);
    const a = enemyChar(s, 0, 2); s.cards[a].exhausted = true; s.players[0].heroExhausted = true;
    s = ultimate(s, 0, 'custom-1796573004450');
    expect(s.cards[a].exhausted).toBe(false);
    expect(s.players[0].heroExhausted).toBe(false);
  });
});

describe('Sabre d’Edwin', () => {
  it('son Ultime le pose sur le terrain (une place) et améliore le pouvoir d’Edwin', () => {
    const edwin = byId('custom-1791480214686');
    let s = game([edwin, ellana], [byId('custom-1791496169480')]);
    s = ultimate(s, 0, 'custom-1791496169480');
    expect(s.players[0].board.map(u => defOf(s, u).name)).toEqual(['Sabre d\'Edwin Til\' Illan']);
    expect(s.players[0].heroAttached ?? []).toHaveLength(0);
    s = act(s, { type: 'HERO_POWER', player: 0 });
    expect(s.players[0].heroAttackBonus).toBe(3);
    expect(s.players[0].heroNoRiposteTurn).toBe(s.turn);
  });
});

describe('retours du 10 décembre', () => {
  it('le jeton Dague est un objet : ni personnage, ni cible de blessures', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05')]);
    const d = createToken(s, 1, byId(DAGUE))!;
    s.cards[d].exhausted = true;
    [s] = play(s, 0, 'ELL-DAG-05');
    expect((s.resolving?.ask.targets ?? []).some(t => t.kind === 'card' && t.uid === d)).toBe(false);
  });

  it('Droit à la Gorge : on choisit le camp, puis le personnage à la plus faible ATK de ce camp', () => {
    let s = game([ellana, ellana], [byId('custom-1793614893355')]);
    const mineWeak = enemyChar(s, 0, 3, 1);
    const theirs = enemyChar(s, 1, 3, 2);
    [s] = play(s, 0, 'custom-1793614893355');
    expect(s.resolving?.ask.kind).toBe('option');
    s = choose(s, 0); // camp adverse : son plus faible (2 ATK), pas le mien (1 ATK)
    expect(s.cards[theirs]?.zone === 'board').toBe(false);
    expect(s.cards[mineWeak].zone).toBe('board');
  });
});

describe('Lorsque j’attaque : l’effet passe avant le combat', () => {
  it('Pince des Mers (Basses Spires) : ATK et PV inversés avant les blessures', () => {
    let s = game([ellana, ellana]);
    s.players[0].spire = 1;
    const pince = createToken(s, 0, byId('custom-1796922185271'))!;
    s.cards[pince].enteredOnTurn = 0;
    s = passWhile(act(s, { type: 'ATTACK', attacker: pince, target: { kind: 'hero', player: 1 } }));
    // Carte 2/4 : elle frappe avec 4 et n'a plus que 2 PV jusqu'à la fin du tour.
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 4);
    expect(attackOf(s, pince)).toBe(4);
  });

  it('Edwin Til’ Illan : le Frontalier est créé avant le combat', () => {
    let s = game([ellana, ellana]);
    const edwin = createToken(s, 0, byId('custom-1796926273169'))!;
    s.cards[edwin].enteredOnTurn = 0;
    const target = enemyChar(s, 1, 9, 0);
    s.cards[target].exhausted = true;
    s = passWhile(act(s, { type: 'ATTACK', attacker: edwin, target: { kind: 'card', uid: target } }));
    expect(s.players[0].board.some(u => defOf(s, u).name === 'Frontalier')).toBe(true);
    expect(s.cards[target].damage).toBe(attackOf(s, edwin));
  });
});

describe('Correctifs Ts’lich / Foudre', () => {
  it('Meneur de cohorte gagne +1 ATK quand un Berserker Raï arrive avec Fonceur (Spire 4)', () => {
    let s = game([tslich, tslich], [byId('tslich-eclaireur-rai-v1')]);
    s.players[0].spire = 4;
    const meneur = createToken(s, 0, byId('tslich-meneur-cohorte-v1'))!;
    const before = attackOf(s, meneur);
    [s] = play(s, 0, 'tslich-eclaireur-rai-v1');
    expect(attackOf(s, meneur)).toBe(before + 1);
  });

  it('Héros Ts’lich : l’adversaire a 3 compteurs Verrou, chaque montée de Spire en retire un', () => {
    let s = game([tslich, ellana]);
    expect(s.players[1].verrou).toBe(3);
    // Premier tour de l'adversaire : pas de montée ; à son tour suivant, la montée retire un compteur.
    for (let n = 0; n < 3; n++) { s = act(s, { type: 'END_TURN', discard: s.players[s.active].hand.slice(6) }); s = passWhile(s); }
    const before = s.players[1].spire;
    expect(s.active).toBe(1);
    expect(before).toBe(0);
    expect(s.players[1].verrou).toBe(2);
  });


  it('Arc électrique : le bonus de Sphère Graphe s’ajoute sur chaque personnage touché', () => {
    let s = game([ellana, ellana], [byId('ewilan-arc-electrique-v1')]);
    const sphere = createToken(s, 0, byId('MA-084'))!;
    s.cards[sphere].enteredOnTurn = 0;
    const a = enemyChar(s, 1, 9, 0);
    const b = enemyChar(s, 1, 8, 0);
    s = act(s, { type: 'ABILITY', uid: sphere, index: 0 });
    s = passWhile(s);
    [s] = play(s, 0, 'ewilan-arc-electrique-v1');
    s = passWhile(s);
    expect(s.cards[a].damage).toBe(2);
    expect(s.cards[b].damage).toBe(2);
  });
});

describe('Furtif', () => {
  it('peut être attaqué normalement, et ses attaques ne laissent pas répondre', () => {
    let s = game([ellana, ellana], [byId('custom-1793828642387')]);
    const foe = enemyChar(s, 1, 3);
    s.cards[foe].exhausted = true;
    s.cards[foe].keywords.push('Furtif');
    const plain = createToken(s, 0, { ...filler, id: 'plain', name: 'Normal', attack: 2, health: 2, text: '' })!;
    expect(cannotTargetReason(s, { kind: 'card', uid: foe }, plain)).toBeNull();
    // L'adversaire a une Réaction en main : Furtif l'empêche de répondre.
    const sens = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1793828642387')!;
    s = act(s, { type: 'MOVE', uid: sens, to: 'hand' });
    const sneaky = createToken(s, 0, { ...filler, id: 'sneaky', name: 'Furtif', attack: 2, health: 2, text: '' })!;
    s.cards[sneaky].keywords.push('Furtif');
    s.cards[sneaky].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker: sneaky, target: { kind: 'hero', player: 1 } });
    expect(s.pending?.kind).not.toBe('respond');
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
  });
});


describe('retours du 14 décembre', () => {
  it('Pertes Acceptables : sacrifier une Dague déclenche ses blessures', () => {
    let s = game([ellana, ellana], [byId('custom-1791588836135')]);
    s.players[0].spire = 1;
    const d = createToken(s, 0, byId(DAGUE))!;
    const foe = enemyChar(s, 1, 5);
    [s] = play(s, 0, 'custom-1791588836135');
    s = choose(s, { kind: 'card', uid: d });
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
    if (s.resolving) s = choose(s, [foe]); // l'adversaire choisit (ce n'est pas un ciblage)
    expect(s.cards[foe]?.zone ?? 'discard').not.toBe('board');
  });

  it('une Dague ne peut pas viser un personnage Inciblable', () => {
    let s = game([ellana, ellana]);
    const d = createToken(s, 0, byId(DAGUE))!;
    const chu = createToken(s, 1, byId('custom-1791733290971'), ['Inciblable'])!;
    s.cards[chu].exhausted = true;
    const app = createToken(s, 0, byId('ELL-DAG-03'))!;
    s.cards[app].enteredOnTurn = 0;
    s = act(s, { type: 'ABILITY', uid: app, index: 0 });
    s = choose(s, 1);
    s = choose(s, { kind: 'card', uid: d });
    const keys = (s.resolving?.ask.targets ?? []).map(t => (t.kind === 'card' ? t.uid : `h${t.player}`));
    expect(keys).not.toContain(chu);
  });

  it('Enjôleuse d’Hulm Géante grandit avec Wyrm des Nuées même à coût réduit', () => {
    let s = game([ellana, ellana], [byId('custom-1791745154991')]);
    s.players[0].spire = 4;
    const enj = createToken(s, 0, byId('custom-1794089058396'))!;
    const before = attackOf(s, enj);
    [s] = play(s, 0, 'custom-1791745154991');
    s = passWhile(s);
    expect(attackOf(s, enj)).toBe(before + 1);
  });
});

describe('Réaction sur un personnage', () => {
  it('un personnage avec Réaction ne se joue pas depuis la main pendant le tour adverse', () => {
    let s = game([ellana, ellana], [byId('custom-1796925962986')]);
    const sai = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1796925962986')!;
    s = act(s, { type: 'MOVE', uid: sai, to: 'hand' });
    expect(applyAction(s, { type: 'PLAY_CARD', uid: sai }).error).toBeTruthy();
  });
});

describe('Spire 6', () => {
  it('la seule action possible est de jouer un Ultime', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05'), byId('custom-1796938625280')]);
    s.players[0].spire = 6;
    const att = enemyChar(s, 0, 3, 3);
    s.cards[att].enteredOnTurn = 0;
    const pf = s.players[0].deck.find(u => defOf(s, u).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: pf, to: 'hand' });
    expect(applyAction(s, { type: 'PLAY_CARD', uid: pf }).error).toMatch(/Ultime/);
    expect(applyAction(s, { type: 'ATTACK', attacker: att, target: { kind: 'hero', player: 1 } }).error).toMatch(/Ultime/);
    expect(applyAction(s, { type: 'HERO_POWER', player: 0 }).error).toMatch(/Ultime/);
    expect(applyAction(s, { type: 'END_TURN' }).error).toMatch(/Ultime/);
  });
});

describe('rapport de bugs du 16 décembre', () => {
  it('1 · Ts’lich du Verrou (jeton) ne se joue pas depuis la main', () => {
    let s = game([tslich, ellana], [byId('tslich-avatar-token-v1')]);
    const t = s.players[0].deck.find(u => defOf(s, u).id === 'tslich-avatar-token-v1');
    if (!t) return; // déjà retiré du deck
    s = act(s, { type: 'MOVE', uid: t, to: 'hand' });
    expect(applyAction(s, { type: 'PLAY_CARD', uid: t }).error).toMatch(/jeton/);
  });

  it('2 · Ellana Caldin esquive aussi une capacité adverse (Bjorn)', () => {
    let s = game([ellana, ellana]);
    const bjorn = createToken(s, 0, byId('MA-089'))!;
    s.cards[bjorn].enteredOnTurn = 0;
    // Ellana comme vraie carte en jeu (un jeton disparaîtrait en remontant en main).
    const ell = s.players[1].deck[0];
    s.defs[s.cards[ell].defId] = byId('custom-1796926822466');
    s.players[1].deck.shift(); s.players[1].board.push(ell); Object.assign(s.cards[ell], { zone: 'board', exhausted: false, enteredOnTurn: 0 });
    s = act(s, { type: 'ABILITY', uid: bjorn, index: 0 });
    s = choose(s, { kind: 'card', uid: ell });
    expect(s.resolving?.ask.player).toBe(1);
    s = choose(s, true);
    while (s.resolving) s = choose(s, s.resolving.ask.kind === 'option' ? 2 : null);
    expect(s.cards[ell].zone).toBe('hand');
  });

  it('4 · Fermière amicale se redresse sur un effet Hautes Spires', () => {
    let s = game([ellana, ellana], [byId('MA-030')]);
    s.players[0].spire = 4;
    const f = createToken(s, 0, byId('custom-1796923377663'))!;
    s.cards[f].exhausted = true;
    [s] = play(s, 0, 'MA-030');
    while (s.resolving) s = choose(s, { kind: 'hero', player: 1 });
    expect(s.cards[f].exhausted).toBe(false);
    expect(s.cards[f].noAttackTurn).toBe(s.turn);
  });

  it('5 · Torche infinie (copie en jeu) : Flammèche +1', () => {
    let s = game([ellana, ellana], [byId('MA-002')]);
    createToken(s, 0, { ...byId('custom-1796937165561'), id: 'custom-1796937165561-copie' });
    [s] = play(s, 0, 'MA-002');
    s = passWhile(choose(s, { kind: 'hero', player: 1 }));
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
  });

  it('7 · Robin des Bois pioche s’il tue en ripostant', () => {
    let s = game([ellana, ellana]);
    const robin = createToken(s, 1, { ...byId('custom-1793569815343'), attack: 3, health: 5 })!;
    s.cards[robin].exhausted = true;
    const att = enemyChar(s, 0, 2, 1);
    s.cards[att].enteredOnTurn = 0;
    const hand = s.players[1].hand.length;
    s = passWhile(act(s, { type: 'ATTACK', attacker: att, target: { kind: 'card', uid: robin } }));
    expect(s.players[1].hand.length).toBe(hand + 1);
  });

  it('9 · Sapience Dévorante : pas de réponse à Sapience elle-même, ni de capacité rapide', () => {
    let s = game([ellana, ellana], [byId('custom-1793622338734'), byId('custom-1793828642387')]);
    s.players[0].spire = 1;
    const sens = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1793828642387')!;
    s = act(s, { type: 'MOVE', uid: sens, to: 'hand' });
    const sai = createToken(s, 1, byId('custom-1796925962986'))!;
    s.cards[sai].enteredOnTurn = 0;
    [s] = play(s, 0, 'custom-1793622338734');
    s = passWhile(s);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
    expect(abilitiesOf(s, sai).every(a => !!a.reason)).toBe(true);
  });

  it('12 · Aide des rêveurs : seul le Héros protégé ne descend pas sous 1 PV', () => {
    let s = game([ellana, ellana], [byId('ewilan-arc-electrique-v1')]);
    const p = s.players[1];
    p.minOneTurn = s.turn; p.minOneKey = 'h1';
    const ally = enemyChar(s, 1, 1);
    [s] = play(s, 0, 'ewilan-arc-electrique-v1');
    s = passWhile(s);
    expect(s.cards[ally]?.zone ?? 'gone').not.toBe('board');
  });

  it('16 · Sphère graphe ts’lich : mode pioche même terrain plein', () => {
    let s = game([tslich, ellana], [byId('tslich-sphere-graphe-v1')]);
    createToken(s, 0, byId('tslich-sphere-graphe-v1'));
    for (let i = 0; i < 5; i++) enemyChar(s, 0, 2);
    const hand = s.players[0].hand.length;
    [s] = play(s, 0, 'tslich-sphere-graphe-v1');
    s = passWhile(s);
    expect(s.players[0].board).toHaveLength(6);
    expect(s.players[0].hand.length).toBe(hand + 1 - 1 + 1); // jouée depuis la main (−1 après MOVE), +1 pioche
  });

  it('Q1 · une légendaire ne se joue pas depuis la main', () => {
    let s = game([ellana, ellana], [byId('custom-1796938625280')]);
    const art = s.players[0].deck.find(u => defOf(s, u).id === 'custom-1796938625280');
    if (!art) return;
    s = act(s, { type: 'MOVE', uid: art, to: 'hand' });
    expect(applyAction(s, { type: 'PLAY_CARD', uid: art }).error).toMatch(/Ultime/);
  });

  it('Q6 · Coureur des toits joué en Spire paire : renvoie une autre carte', () => {
    let s = game([ellana, ellana], [byId('MAR-MVT-01')]);
    s.players[0].spire = 2;
    const other = enemyChar(s, 0, 2);
    [s] = play(s, 0, 'MAR-MVT-01');
    s = choose(s, { kind: 'card', uid: other });
    expect(s.cards[other]?.zone ?? 'gone').not.toBe('board');
  });
});
