/* Dagues, Sac marchombre, verrou de Spire, Héros Ts'lich, Coureur des toits, Blocage précis. */
import { describe, expect, it } from 'vitest';
import { applyAction, createGame, defOf, manaAvailable } from './game';
import { attackOf, createToken, healthOf } from './core';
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
const enemyChar = (s: GameState, player: PlayerIndex, hp: number) => {
  const uid = createToken(s, player, { ...filler, id: `dummy${hp}`, name: `Cible ${hp}`, attack: 1, health: hp })!;
  return uid;
};

const ellana = byId('custom-1793556793976');
const tslich = byId('tslich-hero-verrou-v1');

describe('Dagues', () => {
  it('sacrifices successifs : 1, 3 puis 5 blessures', () => {
    let s = game([ellana, ellana]);
    for (let n = 0; n < 3; n++) createToken(s, 0, byId('ELL-DAG-02'));
    const daggers = s.players[0].board.slice();
    const hp = s.players[1].heroHealth;
    s.players[0].spire = 2; // Spire paire, pas de Personnage visé : pas d'effet bonus
    for (const d of daggers) {
      s = act(s, { type: 'ABILITY', uid: d, index: 0 });
      s = choose(s, { kind: 'hero', player: 1 });
    }
    expect(hp - s.players[1].heroHealth).toBe(1 + 3 + 5);
    expect(s.players[0].board).toHaveLength(0);
  });

  it('Spire impaire : Ricochet, les blessures en trop vont au Héros adverse', () => {
    let s = game([ellana, ellana]);
    s.players[0].spire = 3;
    const target = enemyChar(s, 1, 1);
    s.cards[target].exhausted = true; // les Dagues visent les personnages épuisés
    s.players[0].daggersTurn = s.turn; s.players[0].daggersCount = 2; // prochaine Dague : 5 blessures
    const d = createToken(s, 0, byId('ELL-DAG-02'))!;
    const hp = s.players[1].heroHealth;
    s = act(s, { type: 'ABILITY', uid: d, index: 0 });
    s = choose(s, { kind: 'card', uid: target });
    expect(s.cards[target]?.zone === 'board').toBe(false);
    expect(hp - s.players[1].heroHealth).toBe(4);
  });

  it('Spire paire : Récupération, une Dague revient si un Personnage est détruit', () => {
    let s = game([ellana, ellana]);
    s.players[0].spire = 2;
    const target = enemyChar(s, 1, 1);
    s.cards[target].exhausted = true;
    const d = createToken(s, 0, byId('ELL-DAG-02'))!;
    s = act(s, { type: 'ABILITY', uid: d, index: 0 });
    s = choose(s, { kind: 'card', uid: target });
    expect(s.players[0].board.map(u => defOf(s, u).name)).toEqual(['Dague']); // Dague Marchombre → un jeton Dague
  });

  it('pouvoir d’Ellana (épuisez moi) : créer une Dague, que le Sac marchombre peut garder en compteur', () => {
    let s = game([ellana, ellana]);
    s = act(s, { type: 'HERO_POWER', player: 0 });
    s = choose(s, 0); // créer
    expect(s.players[0].board.map(u => defOf(s, u).name)).toEqual(['Dague']);
    expect(s.players[0].heroExhausted).toBe(true);
    const sac = createToken(s, 0, byId('custom-1796681086878'))!;
    s.players[0].heroPowerTurn = 0; s.players[0].heroExhausted = false;
    s = act(s, { type: 'HERO_POWER', player: 0 });
    s = choose(s, 0);
    s = choose(s, true); // dans le Sac
    expect(s.cards[sac].counters).toBe(1);
    // Le compteur se sacrifie comme une Dague (Apprentie marchombre).
    const apprentie = createToken(s, 0, byId('ELL-DAG-03'))!;
    s.cards[apprentie].enteredOnTurn = 0;
    const hp = s.players[1].heroHealth;
    s = act(s, { type: 'ABILITY', uid: apprentie, index: 0 });
    s = choose(s, { kind: 'card', uid: sac });
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.cards[sac].counters).toBe(0);
    expect(hp - s.players[1].heroHealth).toBe(1);
  });
});

describe('Spires', () => {
  it('Ts’lich du Verrou en jeu : l’adversaire ne bouge plus dans les Spires (montée du tour comprise)', () => {
    let s = game([tslich, ellana]);
    createToken(s, 0, byId('tslich-avatar-token-v1'));
    const sp = s.players[1].spire;
    s = act(s, { type: 'END_TURN' }); // tour de B : montée automatique bloquée
    expect(s.players[1].spire).toBe(sp);
  });

  it('Griffe en Spire 5 : une légendaire adverse ne se redresse pas, et le Héros Ts’lich crée un Raï', () => {
    let s = game([tslich, ellana], [byId('tslich-griffe-imagination-v1'), byId('custom-1791474125996')]);
    s.players[0].spire = 5;
    const griffe = s.players[0].deck.find(u => defOf(s, u).id === 'tslich-griffe-imagination-v1')!;
    s = act(s, { type: 'MOVE', uid: griffe, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: griffe });
    s = choose(s, 1); // descendre
    const leg = s.resolving!.ask.targets!.find(t => t.kind === 'card')!;
    s = choose(s, leg);
    if (s.resolving?.ask.kind === 'confirm') s = choose(s, true);
    expect(s.cards[(leg as { uid: string }).uid].skipUntap).toBe(true);
  });

  it('Coureur des toits revient en main après avoir attaqué', () => {
    let s = game([ellana, ellana], [byId('MAR-MVT-01')]);
    const runner = s.players[0].deck.find(u => defOf(s, u).id === 'MAR-MVT-01')!;
    s = act(s, { type: 'MOVE', uid: runner, to: 'board' });
    s.cards[runner].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker: runner, target: { kind: 'hero', player: 1 } });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
    expect(s.cards[runner].zone).toBe('hand');
  });

  it('Blocage précis en Spire impaire : 2 blessures prévenues → l’adversaire bouge de Spire', () => {
    let s = game([ellana, ellana], [byId('custom-1796573889805')]);
    s.players[0].spire = 1;
    const b = s.players[0].deck.find(u => defOf(s, u).id === 'custom-1796573889805')!;
    s = act(s, { type: 'MOVE', uid: b, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: b });
    const attacker = enemyChar(s, 1, 3);
    s.cards[attacker].attackBonus = 1; // 2 ATK
    s = act(s, { type: 'END_TURN' });
    s.cards[attacker].enteredOnTurn = 0;
    const before = s.players[0].heroHealth;
    // Prévention « ce tour » : on la remet pour le tour adverse (Rapide, jouée en réponse).
    s.players[0].prevent = 2; s.players[0].preventUntil = s.turn; s.players[0].blocage = { turn: s.turn, defId: s.cards[b].defId };
    s = act(s, { type: 'ATTACK', attacker, target: { kind: 'hero', player: 0 } });
    expect(s.players[0].heroHealth).toBe(before);
    expect(s.resolving?.ask.kind).toBe('option');
    const sp = s.players[1].spire;
    s = choose(s, 1);
    expect(s.players[1].spire).toBe(sp - 1);
  });

  it('Assassinat parfait : détruit et inflige ses PV au Héros adverse', () => {
    let s = game([ellana, ellana], [byId('custom-1796680390508')]);
    const target = enemyChar(s, 1, 4);
    // Légendaire : c'est une carte de mana, jouée en Ultime à la Spire 6.
    const card = s.players[0].mana.find(u => defOf(s, u).id === 'custom-1796680390508')!;
    s.players[0].spire = 6;
    s = act(s, { type: 'ULTIMATE', uid: card });
    s = choose(s, { kind: 'card', uid: target });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 4);
    void healthOf;
  });
});

describe('fenêtre de réponse', () => {
  it('attaque → le défenseur répond avec Blindage → les blessures sont prévenues', () => {
    let s = game([ellana, ellana], [byId('custom-1792611948348')]);
    const blindage = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1792611948348')!;
    s = act(s, { type: 'MOVE', uid: blindage, to: 'hand' });
    const attacker = enemyChar(s, 0, 3);
    s.cards[attacker].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker, target: { kind: 'hero', player: 1 } });
    expect(s.pending?.kind).toBe('respond');
    // L'attaquant ne peut rien faire pendant la réponse.
    expect(applyAction(s, { type: 'END_TURN' }).error).toBeTruthy();
    s = act(s, { type: 'PLAY_CARD', uid: blindage });
    expect(s.players[1].prevent).toBeGreaterThanOrEqual(2);
    s = act(s, { type: 'PASS' });
    expect(s.pending).toBeNull();
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
  });

  it('pas de fenêtre si le défenseur n’a aucune carte rapide jouable', () => {
    let s = game([ellana, ellana]);
    const attacker = enemyChar(s, 0, 3);
    s.cards[attacker].enteredOnTurn = 0;
    s = act(s, { type: 'ATTACK', attacker, target: { kind: 'hero', player: 1 } });
    expect(s.pending).toBeNull();
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 1);
  });
});

describe('légendaires permanentes', () => {
  it('Catalyseur en Ultime : une copie sur le terrain, la carte reste retournée et compte comme volonté', () => {
    let s = game([ellana, ellana], [byId('custom-1793557585607')]);
    const cat = s.players[0].mana.find(u => defOf(s, u).id === 'custom-1793557585607')!;
    s.players[0].spire = 6;
    s = act(s, { type: 'ULTIMATE', uid: cat });
    expect(s.cards[cat].zone).toBe('mana');
    expect(s.cards[cat].flipped).toBe(true);
    expect(s.players[0].mana).toHaveLength(3);
    const copy = s.players[0].board.find(u => defOf(s, u).name === 'Catalyseur en surtension');
    expect(copy).toBeTruthy();
    // La carte retournée sert toujours à payer.
    s.players[0].tempMana = 0;
    for (const u of s.players[0].mana) s.cards[u].exhausted = false;
    expect(manaAvailable(s, 0)).toBe(3);
  });
});

describe('répartition et réponses', () => {
  it('Orage fulminant : répartition validée (total exact, 2 cibles au plus)', () => {
    let s = game([ellana, ellana], [byId('proto-ewilan-v1-orage-camille')]);
    const a1 = enemyChar(s, 1, 5), a2 = enemyChar(s, 1, 5), a3 = enemyChar(s, 1, 5);
    for (const u of [a1, a2, a3]) s.cards[u].exhausted = true;
    const orage = s.players[0].deck.find(u => defOf(s, u).id === 'proto-ewilan-v1-orage-camille')!;
    s = act(s, { type: 'MOVE', uid: orage, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: orage });
    expect(s.resolving?.ask.kind).toBe('distribute');
    const amount = s.resolving!.ask.amount!;
    expect(applyAction(s, { type: 'CHOOSE', answer: { alloc: { [a1]: 1, [a2]: 1, [a3]: 1 } } }).error).toBeTruthy(); // trop de blessures / de cibles
    expect(applyAction(s, { type: 'CHOOSE', answer: { alloc: { [a1]: 1 } } }).error).toBeTruthy();
    s = choose(s, { alloc: { [a1]: amount - 1, h1: 1 } });
    expect(s.cards[a1].damage).toBe(amount - 1);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 1);
  });

  it('Rapide : on répond à une instance de blessures d’un effet (Point faible → Sixième sens)', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05'), byName('Sixième sens')]);
    const sens = s.players[1].deck.find(u => defOf(s, u).name === 'Sixième sens')!;
    s = act(s, { type: 'MOVE', uid: sens, to: 'hand' });
    const pf = s.players[0].deck.find(u => defOf(s, u).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: pf, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: pf });
    s = choose(s, { kind: 'hero', player: 1 });
    // Le défenseur a une carte rapide : la question lui est posée.
    expect(s.resolving?.ask.player).toBe(1);
    expect(s.resolving?.ask.cards).toContain(sens);
    s = choose(s, [sens]);
    if (s.resolving) s = choose(s, null); // plus rien à jouer
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
    expect(s.cards[sens].zone).toBe('discard');
  });

  it('Spire 6 : les cartes de la main attendent l’Ultime', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05'), byId('custom-1791474125996')]); // + une légendaire (Tonnerre de Zeus)
    const pf = s.players[0].deck.find(u => defOf(s, u).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: pf, to: 'hand' });
    s.players[0].spire = 6;
    expect(applyAction(s, { type: 'PLAY_CARD', uid: pf }).error).toMatch(/Ultime/);
  });
});

describe('retours du 9 décembre', () => {
  it('les Personnages se soignent à la fin du tour (pas le Héros)', () => {
    let s = game([ellana, ellana]);
    const a = enemyChar(s, 1, 4);
    s.cards[a].damage = 2;
    s.players[1].heroHealth -= 3;
    s = act(s, { type: 'END_TURN' });
    expect(s.cards[a].damage).toBe(0);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 3);
  });

  it('une prévention ne couvre qu’une instance : le reste disparaît', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05')]);
    s.players[1].prevent = 3; s.players[1].preventUntil = s.turn;
    const d = createToken(s, 0, byId('ELL-DAG-02'))!;
    s = act(s, { type: 'ABILITY', uid: d, index: 0 });
    s = choose(s, { kind: 'hero', player: 1 }); // 1 blessure, entièrement prévenue
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth);
    expect(s.players[1].prevent).toBe(0);
    const u = s.players[0].deck.find(x => defOf(s, x).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: u, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: u });
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth - 2);
  });

  it('« Je deviens Éternel » : Pris dans les courants reste sur le terrain à la Spire 4', () => {
    let s = game([ellana, ellana], [byId('MA-030')]);
    s.players[0].spire = 4;
    const u = s.players[0].deck.find(x => defOf(s, x).id === 'MA-030')!;
    s = act(s, { type: 'MOVE', uid: u, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: u });
    expect(s.cards[u].zone).toBe('board');
  });

  it('Surcharge orageuse devient Éternelle si elle inflige plus de 2 blessures (avec un bonus)', () => {
    let s = game([ellana, ellana], [byId('custom-1793227975888')]);
    const target = enemyChar(s, 1, 6);
    s.players[0].damageBonus = 1; s.players[0].damageBonusTurn = s.turn;
    const u = s.players[0].deck.find(x => defOf(s, x).id === 'custom-1793227975888')!;
    s = act(s, { type: 'MOVE', uid: u, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: u });
    // « redressé ou non » : la cible redressée est permise.
    expect(s.resolving?.ask.targets?.some(t => t.kind === 'card' && t.uid === target)).toBe(true);
    s = choose(s, { kind: 'card', uid: target });
    expect(s.cards[target].damage).toBe(3);
    expect(s.cards[u].zone).toBe('board');
    expect(s.cards[u].exhausted).toBe(true);
  });

  it('un Dessin à blessures ne vise pas un allié redressé', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05')]);
    const up = enemyChar(s, 1, 4), tapped = enemyChar(s, 1, 4);
    s.cards[tapped].exhausted = true;
    const u = s.players[0].deck.find(x => defOf(s, x).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: u, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: u });
    const keys = (s.resolving?.ask.targets ?? []).map(t => (t.kind === 'card' ? t.uid : `h${t.player}`));
    expect(keys).toContain(tapped);
    expect(keys).not.toContain(up);
    expect(keys).toContain('h1');
  });

  it('historique : capacités et Dagues sacrifiées y apparaissent', () => {
    let s = game([ellana, ellana]);
    const d = createToken(s, 0, byId('ELL-DAG-02'))!;
    s = act(s, { type: 'ABILITY', uid: d, index: 0 });
    s = choose(s, { kind: 'hero', player: 1 });
    expect((s.played ?? []).map(e => e.how)).toEqual(['ability', 'sacrifice']);
  });
});

describe('questions au milieu d’un effet', () => {
  it('Précision des Marchombres : la Dague créée existe à l’écran quand on demande laquelle sacrifier, même terrain plein', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-08')]);
    for (let i = 0; i < 5; i++) createToken(s, 0, byId('ELL-DAG-02'));
    s.players[0].spire = 6;
    const p = s.players[0].mana.find(u => defOf(s, u).id === 'ELL-DAG-08')!;
    s = act(s, { type: 'ULTIMATE', uid: p });
    let guard = 0;
    while (s.resolving && s.phase === 'playing' && guard++ < 30) {
      const a = s.resolving.ask;
      for (const t of a.targets ?? []) if (t.kind === 'card') expect(s.cards[t.uid]).toBeTruthy();
      for (const u of a.cards ?? []) expect(s.cards[u]).toBeTruthy();
      const mine = (a.targets ?? []).find(t => t.kind === 'card' && s.cards[t.uid].owner === 0);
      s = choose(s, a.kind === 'target' ? (mine ?? a.targets?.find(t => t.kind === 'hero') ?? null) : a.kind === 'confirm' ? false : null);
    }
    expect(s.players[0].board.length).toBeLessThanOrEqual(6); // 1, 3, 5, 7… blessures : la partie peut finir avant
  });
});

describe('cartes du 9 décembre', () => {
  it('Gommeur répond à la capacité d’un Dessin Éternel : le Dessin est détruit et sa capacité annulée', () => {
    let s = game([ellana, ellana]);
    const fragment = createToken(s, 0, byId('custom-1796497257293'))!; // Fragment d'Éther (capacité : piocher)
    s.cards[fragment].eternal = true;
    const gommeur = createToken(s, 1, byId('custom-1791733163959'))!;
    s.cards[gommeur].enteredOnTurn = 0;
    const hand = s.players[0].hand.length;
    s = act(s, { type: 'ABILITY', uid: fragment, index: 0 });
    expect(s.pending?.kind).toBe('respond');
    s = act(s, { type: 'ABILITY', uid: gommeur, index: 0 });
    expect(s.cards[fragment]?.zone === 'board').toBe(false);
    s = act(s, { type: 'PASS' });
    expect(s.players[0].hand.length).toBe(hand); // pas de pioche
  });

  it('Goule : ATK = niveau de Spire', () => {
    const s = game([ellana, ellana]);
    const g = createToken(s, 0, byId('custom-1791735655662'))!;
    s.players[0].spire = 4;
    expect(attackOf(s, g)).toBe(4);
  });

  it('Danse des Lames : les Dagues visent aussi les personnages redressés ce tour', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-08')]);
    const up = enemyChar(s, 1, 9);
    s.players[0].spire = 6;
    const p = s.players[0].mana.find(u => defOf(s, u).id === 'ELL-DAG-08')!;
    s = act(s, { type: 'ULTIMATE', uid: p });
    // Sacrifie la Dague créée.
    const dag = s.resolving!.ask.targets!.find(t => t.kind === 'card')!;
    s = choose(s, dag);
    expect(s.resolving?.ask.targets?.some(t => t.kind === 'card' && t.uid === up)).toBe(true);
  });

  it('Héritage de Merwyn : 2 prévenues, 3 si les blessures viennent d’un Dessin', () => {
    let s = game([ellana, ellana], [byId('ELL-DAG-05'), byId('custom-1796825592130')]);
    const her = s.players[1].deck.find(u => defOf(s, u).id === 'custom-1796825592130')!;
    s = act(s, { type: 'MOVE', uid: her, to: 'hand' });
    const pf = s.players[0].deck.find(u => defOf(s, u).id === 'ELL-DAG-05')!;
    s = act(s, { type: 'MOVE', uid: pf, to: 'hand' });
    s = act(s, { type: 'PLAY_CARD', uid: pf });
    s = choose(s, { kind: 'hero', player: 1 });
    s = choose(s, [her]);
    if (s.resolving) s = choose(s, null);
    expect(s.players[1].heroHealth).toBe(s.players[1].heroMaxHealth); // 2 blessures, 3 prévenues
  });

  it('Champ de protection magnétique (Hautes Spires) : blessé, il renvoie 1 blessure', () => {
    let s = game([ellana, ellana]);
    const champ = createToken(s, 1, byId('custom-1796827184620'))!;
    s.cards[champ].eternal = true;
    s.players[1].spire = 4;
    const d = createToken(s, 0, byId('custom-1793565190212'))!;
    s = act(s, { type: 'ABILITY', uid: d, index: 0 });
    s = choose(s, { kind: 'hero', player: 1 });
    expect(s.players[0].heroHealth).toBe(s.players[0].heroMaxHealth - 1);
  });

  it('Chargez : pioche et redresse Héros et personnages', () => {
    let s = game([ellana, ellana], [byId('custom-1796573004450')]);
    const a = enemyChar(s, 0, 2); s.cards[a].exhausted = true; s.players[0].heroExhausted = true;
    // Chargez est légendaire : c'est une carte de volonté, jouée en Ultime.
    const u = s.players[0].mana.find(x => defOf(s, x).id === 'custom-1796573004450')!;
    s.players[0].spire = 6;
    s = act(s, { type: 'ULTIMATE', uid: u });
    expect(s.cards[a].exhausted).toBe(false);
    expect(s.players[0].heroExhausted).toBe(false);
  });
});
