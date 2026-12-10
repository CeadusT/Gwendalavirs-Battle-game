/* ==========================================================================
   Effets programmés des cartes du set « D'un monde à l'autre ».
   Une entrée par carte (clé : id de la carte dans le deckbuilder ; le nom
   sert de secours si l'id change). Voir effects.ts pour le contexte « c ».
   ========================================================================== */

import type { GameState, PlayerIndex } from './types';
import type { Ctx, TargetFilter } from './effects';
import type { GameEvent } from './core';
import { attackOf, categoryOf, createToken, recordPlayed, defOf, faceDownLegends, healthOf, heroAttackOf, heroDefOf, isAlly, other, untilMyNextTurn } from './core';
import { isLegendDef } from './keywords';
import { RULES } from './rules';
import { setCardById, setCardByName, tokenDef } from './tokens';

export interface Ability {
  label: string;
  /** Zone où la capacité s'utilise (terrain par défaut, ou zone de mana). */
  zone?: 'board' | 'mana';
  cost?: { tap?: boolean; sacrifice?: boolean; counter?: boolean; mana?: number };
  condition?: (s: GameState, uid: string) => string | null;
  /** Rapide : utilisable pendant le tour adverse (et en réponse). */
  quick?: boolean;
  run: (c: Ctx) => void;
}

export interface Trigger {
  when?: (s: GameState, x: { uid: string | null; owner: PlayerIndex; event: GameEvent }) => boolean;
  run: (c: Ctx) => void;
}

export interface CardScript {
  /** Dessin lancé, ou carte qui arrive en jeu (effets « ➔ Spire X »). Les légendaires : leur Ultime. */
  play?: (c: Ctx) => void;
  ultimate?: (c: Ctx) => void;
  power?: { cost: number; label: string; tap?: boolean; run: (c: Ctx) => void };
  /** L'adversaire ne peut pas bouger dans les Spires tant que cette carte est en jeu. */
  locksEnemySpire?: boolean;
  abilities?: Ability[];
  triggers?: Partial<Record<GameEvent['type'], Trigger>>;
  staticBonus?: (s: GameState, uid: string) => { atk?: number; hp?: number; keywords?: string[] };
  cost?: (s: GameState, uid: string) => number;
  canPlay?: (s: GameState, uid: string) => string | null;
  /** Effet laissé à la main (clic droit) : pourquoi. */
  manual?: string;
}

/* ---------- Cibles courantes ---------- */

const ANY: TargetFilter = {};
const ANY_CHAR: TargetFilter = { heroes: 'none', kind: 'ally' };
const ENEMY_CHAR: TargetFilter = { heroes: 'none', side: 'enemy', kind: 'ally' };
const MY_CHAR: TargetFilter = { heroes: 'none', side: 'mine', kind: 'ally' };
const ANY_PERM: TargetFilter = { heroes: 'none', kind: 'permanent' };
const ENEMY_PERM: TargetFilter = { heroes: 'none', side: 'enemy', kind: 'permanent' };
const MY_PERM: TargetFilter = { heroes: 'none', side: 'mine', kind: 'permanent' };

const ownerSpire = (s: GameState, uid: string) => s.players[s.cards[uid].owner].spire;
const isMine = (owner: PlayerIndex) => (x: { owner: PlayerIndex; event: GameEvent }) => x.event.player === owner;
const self = (x: { uid: string | null; event: GameEvent }) => !!x.uid && x.event.uid === x.uid;
const named = (s: GameState, uid: string, part: string) => defOf(s, uid).name.toLowerCase().includes(part.toLowerCase());
const lowSpireOnly = (s: GameState, uid: string) => (ownerSpire(s, uid) <= 2 ? null : 'Seulement dans les Basses Spires (0 à 2).');
const sacrificeSelf: Ability['cost'] = { sacrifice: true };
const tapSelf: Ability['cost'] = { tap: true };

/** Détruire un allié épuisé adverse ; au palier indiqué, n'importe quel allié adverse (épuisé d'abord). */
const destroyExhausted = (tier: number) => (c: Ctx) => {
  if (c.at(tier)) {
    const uid = c.pickCard('quel allié adverse épuiser puis détruire ?', ENEMY_CHAR);
    c.tap(uid);
    c.destroy(uid);
  } else c.destroy(c.pickCard('quel allié adverse épuisé détruire ?', { ...ENEMY_CHAR, exhausted: true }));
};


/* ---------- Dagues (Marchombres) ---------- */

const isDagger = (s: GameState, uid: string) => /^dague\b/i.test(defOf(s, uid).name.trim());
const isSac = (s: GameState, uid: string) => /^sac march/i.test(defOf(s, uid).name.trim());
/** Dagues contrôlées : celles du terrain + les compteurs du Sac marchombre. */
const daggerCount = (s: GameState, p: PlayerIndex) =>
  s.players[p].board.reduce((n, u) => n + (isDagger(s, u) ? 1 : isSac(s, u) ? s.cards[u].counters : 0), 0);

/** Crée une Dague (ou, avec un Sac marchombre pas plein, un compteur à la place). */
function createDagger(c: Ctx) {
  const sac = c.board(c.me).find(u => isSac(c.s, u) && c.s.cards[u].counters < 3);
  if (sac && c.confirm('mettre la nouvelle Dague dans le Sac marchombre (1 compteur) au lieu du terrain ?')) {
    c.s.cards[sac].counters += 1;
    c.log(`Sac marchombre : ${c.s.cards[sac].counters} compteur${c.s.cards[sac].counters > 1 ? 's' : ''} (comptent comme des Dagues).`);
    return;
  }
  // « Créez un jeton Dague » : le jeton (sans les effets de Spire de la Dague Marchombre).
  createToken(c.s, c.me, setCardById('custom-1793565190212') ?? tokenDef('Dague'));
}

/** Choisit une de ses Dagues (ou un compteur du Sac). */
const pickDagger = (c: Ctx, prompt: string, optional = false) =>
  c.pickCard(prompt, { heroes: 'none', side: 'mine', kind: 'permanent', test: u => isDagger(c.s, u) || (isSac(c.s, u) && c.s.cards[u].counters > 0) }, optional);

/** Sacrifie une Dague : 1 blessure, +2 par Dague déjà sacrifiée ce tour (1, 3, 5…), à n'importe quelle cible. */
function sacrificeDagger(c: Ctx, uid: string, bonus = 0) {
  const s = c.s;
  const p = s.players[c.me];
  if (p.daggersTurn !== s.turn) { p.daggersTurn = s.turn; p.daggersCount = 0; }
  const amount = 1 + 2 * p.daggersCount + bonus;
  p.daggersCount += 1;
  // Récupération / Ricochet : seulement les Dagues qui l'ont dans leur texte (Dague Marchombre).
  const tiers = /spire\s+paire/i.test(defOf(s, uid).text);
  const even = tiers && c.even;
  const odd = tiers && c.odd;
  recordPlayed(s, c.me, s.cards[uid].defId, 'sacrifice', `${amount} blessure${amount > 1 ? 's' : ''}`);
  if (isSac(s, uid)) { s.cards[uid].counters -= 1; c.log('Un compteur du Sac marchombre est sacrifié comme une Dague.'); }
  else c.destroy(uid);
  // Cibles : les Héros et les personnages épuisés (redressés aussi avec Danse des Lames).
  const any = p.daggersAnyTurn === s.turn;
  const target = c.pick(`la Dague sacrifiée inflige ${amount} blessure${amount > 1 ? 's' : ''} à quelle cible ?`, { kind: 'ally', test: u => any || s.cards[u].exhausted });
  if (!target) return;
  const victim = target.kind === 'card' && isAlly(s, target.uid) ? target.uid : null;
  const enemyVictim = !!victim && s.cards[victim].owner === c.opp;
  const remaining = victim ? healthOf(s, victim) - s.cards[victim].damage : 0;
  const dealt = c.hit(target, amount, p.daggersNoInterceptTurn === s.turn);
  const killed = !!victim && (!s.cards[victim] || s.cards[victim].zone !== 'board');
  if (!killed) return;
  // Spire paire : Récupération ; Spire impaire : Ricochet.
  if (even) createDagger(c);
  else if (odd && dealt > remaining) c.hit(c.enemyHero, dealt - remaining, true, true);
  if (enemyVictim && p.chasseTurn === s.turn) c.draw(1);
}

const daggerAbility: Ability = {
  label: 'Payer 1 : me sacrifier', cost: { mana: 1 },
  run: c => { if (c.uid && c.s.cards[c.uid]) sacrificeDagger(c, c.uid); },
};

/** Danse des Lames : les Dagues visent aussi les redressés, 1 Dague, puis autant de sacrifices que voulu. */
const precision = (c: Ctx) => {
  c.s.players[c.me].daggersAnyTurn = c.s.turn;
  c.log('Jusqu’à la fin du tour, tes Dagues peuvent viser les personnages redressés.');
  createDagger(c);
  for (let n = 0; n < 12; n++) {
    const d = pickDagger(c, 'sacrifier une Dague ? (Passer pour arrêter)', true);
    if (!d) break;
    sacrificeDagger(c, d);
  }
};

const S: Record<string, CardScript> = {
  /* ---------------- Feu (Rouge) ---------------- */
  'MA-002': { // Flammèche
    play: c => {
      c.hitChosen(1);
      if (c.at(2) && c.uid && c.s.cards[c.uid]?.zone === 'board') c.s.cards[c.uid].counters = 3;
    },
    abilities: [{
      label: 'Retirer un compteur : 1 blessure', cost: { tap: true, counter: true },
      run: c => {
        c.hitChosen(1);
        if (c.uid && c.s.cards[c.uid] && c.s.cards[c.uid].counters <= 0) { c.move(c.uid, 'discard'); c.log('Flammèche n’a plus de compteur : elle est défaussée.'); }
      },
    }],
  },
  'MA-009': { play: c => c.hitChosen(2 + c.board(c.me).filter(u => named(c.s, u, 'Flammèche')).length) }, // Brasier
  'MA-010': { play: c => c.hit(c.enemyHero, 2 + (c.at(5) ? [0, 1, 2, 4][Math.min(3, c.faceDown())] : 0)) }, // Feux Follets
  'tslich-eclaireur-rai-v1': { // Berserker Raï
    play: c => {
      if (!c.at(4) || !c.uid || c.s.cards[c.uid]?.zone !== 'board') return;
      c.tempAtk(c.uid, 1);
      if (!c.s.cards[c.uid].keywords.includes('Fonceur')) c.s.cards[c.uid].keywords.push('Fonceur');
    },
  },
  'tslich-pas-cote-tactique-v1': { play: c => { c.s.players[c.me].nextCharBuff = { turn: c.s.turn, fonceur: true, atk: c.at(2) ? 1 : 0 }; c.log('Le prochain Personnage joué ce tour gagne Fonceur.'); } },
  'custom-1791587033827': { triggers: { died: { when: (_s, x) => self(x), run: c => { c.token('Éclaireur Raï'); } } } }, // Duo infernal
  'custom-1791737322871': { play: c => { c.destroy(c.pickCard('quel allié détruire ?', ANY_CHAR)); c.hitChosen(3); } }, // Rafale mortelle
  'custom-1791738976016': { // Fracture Vermillion
    play: c => {
      c.draw(c.at(5) ? 2 : 1);
      const [card] = c.pickCards('défausse une carte de ta main.', c.s.players[c.me].hand, 1, 1);
      if (!card) return;
      const red = defOf(c.s, card).color === 'Rouge';
      c.discard(card);
      if (red) c.hit(c.pick('carte Rouge défaussée : 2 blessures à un permanent (facultatif).', c.dmgFilter(ANY_CHAR), true), 2);
    },
  },
  'custom-1791754664327': { // Suis moi, je te fuis
    play: c => {
      const mine = c.s.players[c.me].spire;
      const theirs = c.s.players[c.opp].spire;
      c.touchedSpire();
      if (c.even) c.spireTo(theirs);
      else if (c.odd) { c.spireTo(theirs); c.spireTo(mine, c.opp); }
    },
  },
  'custom-1793126757513': { // Déferlement de Raïs
    play: c => {
      const created = c.token('Éclaireur Raï', RULES.boardSlots - c.board(c.me).length);
      if (created.length <= 3) for (const u of c.allies(c.me)) c.tempAtk(u, 1);
    },
  },
  'custom-1793401145416': { play: c => c.destroy(c.pickCard('que détruire ?', c.at(0) ? { ...ANY_PERM, nonLegend: true } : { ...ANY_CHAR, nonLegend: true })) }, // Météore céleste
  'custom-1793555850425': { // Déluge de Flammes
    play: c => {
      c.hit(c.enemyHero, 4);
      const uid = c.pickCard('retourner une de tes légendaires face cachée pour 4 blessures de plus ?', { heroes: 'none', side: 'mine', kind: 'mana', test: u => !c.s.cards[u].flipped && isLegendDef(defOf(c.s, u)) }, true);
      if (uid) { c.s.cards[uid].flipped = true; c.hit(c.enemyHero, 4); }
    },
  },
  'custom-1793561843581': { // Consumer par les Flammes
    play: c => {
      const n = c.option('monter de combien de Spires ?', ['0', '1', '2', '3']);
      if (n) c.spireBy(n);
      for (let k = 0; k < 2; k++) { const top = c.s.players[c.me].deck[c.s.players[c.me].deck.length - 1]; if (top) c.discard(top); }
    },
  },
  'custom-1793561919421': { // Ascension incandescente
    play: c => {
      const high = c.high;
      c.upOrDown();
      if (!high) return;
      const [card] = c.pickCards('défausse une carte, puis pioche.', c.s.players[c.me].hand, 1, 1);
      if (card) c.discard(card);
      c.draw(1);
    },
  },
  'custom-1793562429885': { play: c => c.hitAll(2, { heroes: true, allies: true }) }, // Souffle du Gardien
  'custom-1793612441590': { triggers: { discarded: { when: (_s, x) => self(x), run: c => { c.hitChosen(1); } } } }, // Compagnon de Braise
  'custom-1793622338734': { play: c => { c.hit(c.enemyHero, 2); if (c.odd) c.s.players[c.opp].noHealTurn = c.s.turn; } }, // Sapience Dévorante
  'custom-1794130424116': { // À tout prix
    play: c => {
      const uid = c.pickCard('quelle légendaire retourner face cachée ?', { heroes: 'none', side: 'mine', kind: 'mana', test: u => !c.s.cards[u].flipped && isLegendDef(defOf(c.s, u)) });
      if (uid) c.s.cards[uid].flipped = true;
      c.tempMana(1);
      c.draw(1);
    },
  },
  'custom-1796292956551': { play: c => c.tempAtk(c.pickCard('quel personnage gagne de l’ATK ?', ANY_CHAR), c.at(2) ? c.faceDown() : 1) }, // Esprit combatif
  'custom-1791733449502': { // Arkamentaï (Héros)
    triggers: {
      died: {
        when: (s, x) => x.event.player === other(x.owner) && x.event.byPlayer === x.owner && s.players[x.owner].heroTriggerTurn !== s.turn && !s.players[x.owner].heroExhausted,
        run: c => {
          if (!c.confirm('un allié adverse est détruit : épuiser Arkamentaï pour donner +1 ATK à un allié ?')) return;
          const p = c.s.players[c.me];
          p.heroExhausted = true;
          p.heroTriggerTurn = c.s.turn;
          c.tempAtk(c.pickCard('quel allié gagne +1 ATK ?', MY_CHAR), 1);
        },
      },
    },
  },

  /* ---------------- Eau (Bleu) ---------------- */
  'MA-022': { play: c => c.hit(c.enemyHero, Math.max(0, 4 - c.spire)) }, // Courant rebelle
  'MA-029': { play: c => { if (c.even) c.upOrDown(); else { c.spireTo(0, c.me); c.spireTo(0, c.opp); } } }, // Mer calme
  'MA-030': { // Pris dans les courants
    play: c => c.hit(c.enemyHero, 2),
    abilities: [{ label: 'Basses Spires : 2 blessures', cost: tapSelf, condition: lowSpireOnly, run: c => { c.hitChosen(2); } }],
  },
  'MA-092': { // Maniel
    staticBonus: (s, uid) => (ownerSpire(s, uid) % 2 === 0 ? { atk: 1, hp: 1 } : {}),
    triggers: { killed: { when: (_s, x) => self(x) && x.event.amount === 1, run: c => { if (c.uid && c.s.cards[c.uid]) c.s.cards[c.uid].untapAtEnd = true; } } },
  },
  'MA-094': { abilities: [{ label: 'Gagner 4 PV', cost: tapSelf, run: c => c.gain(4) }] }, // Artis Valpierre
  'proto-ewilan-v1-courant': { play: c => c.prevent(3) }, // Mur d'eau
  'custom-1791480317487': { power: { cost: 1, label: 'Piocher (1 volonté)', run: c => c.draw(1) } }, // Maître Duom
  'custom-1791483154577': { abilities: [{ label: 'Sacrifier : +2 volonté au prochain Dessin Éternel', cost: sacrificeSelf, run: c => { c.s.players[c.me].chroniquesTurn = c.s.turn; c.log('Le prochain Dessin qui devient Éternel ce tour donne 2 volonté.'); } }] }, // Chroniques
  'custom-1793118825990': { play: c => { for (const u of c.board(c.opp)) c.tap(u, true); } }, // Nova Hivernale
  'custom-1793119559091': { play: c => { if (c.at(2) && c.def) c.copyToken(c.def); } }, // Nuage protecteur
  'custom-1793123596496': { play: c => c.tap(c.pickCard('quel permanent adverse épuiser ?', ENEMY_PERM), c.at(1)) }, // Hypothermie
  'custom-1793229301887': { play: c => { if (c.even) { c.hitChosen(2); c.gain(1); } else { c.hitChosen(1); c.gain(2); } } }, // Pluie réparatrice
  'custom-1793459547448': { play: c => { const at3 = c.at(3); c.upOrDown(); if (at3) c.gain(2); } }, // Onde Apaisante
  'custom-1793556638911': { play: c => c.split(3 + 2 * c.board(c.me).filter(u => c.s.cards[u].eternal).length, 99) }, // Maelström
  'custom-1793563740740': { // Braver la tempête
    play: c => { c.hitChosen(3, { ...ENEMY_CHAR }, 'inflige 3 blessures à quel allié adverse ?'); },
    abilities: [{ label: 'Descendre d’une Spire, épuiser un allié adverse', cost: tapSelf, run: c => { c.spireBy(-1); c.tap(c.pickCard('épuise quel allié adverse ?', ENEMY_CHAR)); } }],
  },
  'custom-1796496844966': { play: destroyExhausted(5) }, // Contrôle 1
  'custom-1793564281684': { play: c => { const at4 = c.at(4); c.hitChosen(2); if (at4) c.spireBy(-2); } }, // Pluie de grêlons
  'custom-1793702742840': { // Mémoire de la dame
    play: c => {
      const p = c.s.players[c.me];
      for (const uid of c.pickCards('remets jusqu’à 3 cartes de ta défausse sous ton deck.', p.discard, 0, 3)) {
        p.discard.splice(p.discard.indexOf(uid), 1);
        p.deck.unshift(uid);
        c.s.cards[uid].zone = 'deck';
      }
      c.gain(3);
      c.draw(1);
    },
  },
  'custom-1793713012475': { play: c => { if (c.at(2)) c.hitChosen(2); } }, // Nuage Farceur
  'custom-1795778023774': { // Aide des rêveurs d'Ondiane
    play: c => {
      c.prevent(1);
      if (!c.at(0)) return;
      const t = c.pick('soigne 3 PV à un Héros ou un personnage.', { kind: 'ally' });
      if (t?.kind === 'hero') c.gain(3, t.player); else if (t) c.healCard(t.uid, 3);
    },
  },
  'custom-1796497257293': { // Fragment d'Éther (toujours Éternel, arrive épuisé)
    play: c => c.draw(1),
    abilities: [{ label: 'Piocher une carte', cost: tapSelf, run: c => c.draw(1) }],
  },
  'custom-1794090096285': { manual: 'Cette carte n’a pas de texte dans le deckbuilder.' }, // Franchir l'avalanche

  /* ---------------- Vent (Vert) ---------------- */
  'MA-082': { play: c => { for (const p of [c.opp, c.me]) for (const u of c.board(p)) if (!isLegendDef(defOf(c.s, u))) c.bounce(u); } }, // Tempête Furieuse
  'custom-1791495026181': { play: c => c.heroAtk(c.at(3) ? 3 : 2) }, // Légende du Guerrier Absolu
  'custom-1791735341359': { manual: 'Provocation n’existe plus : texte à réécrire.' }, // Ours élastique
  'custom-1793452540470': { play: c => c.bounce(c.pickCard('renvoie un permanent que tu contrôles dans ta main.', MY_PERM)) }, // Clan d'ogres
  'custom-1793556793976': { // Ellana, Fille du Vent (Héros) : « Épuisez moi : créez un jeton Dague ou sacrifiez une Dague »
    power: {
      cost: 0, tap: true, label: 'Créer ou sacrifier une Dague',
      run: c => {
        const pick = c.option('créer un jeton Dague ou sacrifier une Dague ?', ['Créer une Dague', 'Sacrifier une Dague'], [false, daggerCount(c.s, c.me) === 0]);
        if (pick === 0) createDagger(c);
        else { const d = pickDagger(c, 'quelle Dague sacrifier ?'); if (d) sacrificeDagger(c, d); }
      },
    },
  },
  'custom-1793563568044': { play: c => { if (c.at(4)) c.tempAtk(c.pickCard('quel personnage adverse perd 1 ATK ?', ENEMY_CHAR), -1); } }, // Informatrice Furtive
  'custom-1793563603212': { // Pas de l'ombre
    play: c => {
      const even = c.even;
      c.upOrDown();
      if (!even) return;
      const uid = c.pickCard('renvoyer un de tes permanents en main pour gagner 1 volonté ? (facultatif)', MY_PERM, true);
      if (uid) { c.bounce(uid); c.tempMana(1); }
    },
  },
  'custom-1793565060123': { play: c => c.bounce(c.pickCard('quel permanent non légendaire renvoyer en main ?', { ...ANY_PERM, nonLegend: true })) }, // Vent désorientant
  'custom-1793569815343': { triggers: { killed: { when: (_s, x) => self(x) && x.event.amount === 1, run: c => c.draw(1) } } }, // Robin des Bois
  'custom-1793612084441': { play: c => { c.s.players[c.me].freePlayTurn = c.s.turn; c.log('Les cartes de ta main sont gratuites jusqu’à la fin du tour.'); } }, // Héritage d'Ellundril
  'custom-1793612908925': { abilities: [{ label: 'Héros +1 ATK, sans riposte', cost: tapSelf, run: c => { c.heroAtk(1); c.s.players[c.me].heroNoRiposteTurn = c.s.turn; } }] }, // Gant d'Ambarinal
  'custom-1793614893355': { // Droit à la Gorge
    play: c => {
      const at4 = c.at(4);
      const enemies = c.board(c.opp).filter(u => isAlly(c.s, u) && c.targetable(u));
      if (!enemies.length) return;
      const min = Math.min(...enemies.map(u => attackOf(c.s, u)));
      const uid = c.pickCard(`quel personnage adverse à ${min} ATK (la plus basse) ${at4 ? 'défausser' : 'renvoyer en main'} ?`, { ...ENEMY_CHAR, test: u => attackOf(c.s, u) === min });
      if (at4) c.destroy(uid); else c.bounce(uid);
    },
  },
  'custom-1793617445972': { play: c => { c.hitChosen(1); } }, // Souffle qui Refuse de Mourir
  'custom-1793713231724': { play: c => c.tap(c.pickCard('quel permanent épuiser ?', ANY_PERM), true) }, // Murmures captivants
  'custom-1793713839259': { // Rien ne m'arrête
    play: c => {
      const at4 = c.at(4);
      c.upOrDown();
      if (at4) { c.s.players[c.me].daggersNoInterceptTurn = c.s.turn; c.log('Jusqu’à la fin du tour, tes Dagues ignorent Interception.'); }
    },
  },
  'MA-077': { // Piège de flèches
    cost: (s, uid) => defOf(s, uid).spire - (s.players[s.cards[uid].owner].board.some(u => named(s, u, "Gant d'Ambarinal")) ? 1 : 0),
    play: c => c.hit(c.enemyHero, 4),
  },
  'custom-1793828642387': { play: c => c.prevent(2) }, // Sixième sens
  'custom-1794088876396': { // Anomalie d'Hulm
    play: c => {
      c.destroy(c.pickCard('quel permanent détruire ?', ANY_PERM));
      const p = c.s.players[c.me];
      const hulm = [...p.hand, ...p.deck, ...p.discard].filter(u => named(c.s, u, "Enjôleuse d'Hulm"));
      const [uid] = c.pickCards('jouer gratuitement une Enjôleuse d’Hulm ? (facultatif)', hulm, 0, 1);
      if (uid) c.playFree(uid);
    },
  },
  'custom-1794089058396': { triggers: { played: { when: (_s, x) => isMine(x.owner)(x) && (x.event.amount ?? 0) >= 2 && x.event.uid !== x.uid, run: c => c.marker(c.uid) } } }, // Enjôleuse d'Hulm Géante
  'custom-1794130432812': { play: c => { const uid = c.pickCard('quel allié ? Tu te places sur la Spire égale à son ATK.', MY_CHAR); if (uid) c.spireTo(attackOf(c.s, uid)); } }, // Lien naturel
  'custom-1794253465480': { play: c => { c.draw(1); c.s.players[c.me].untargetableUntil = untilMyNextTurn(c.s, c.me); c.log('Tes permanents ne peuvent pas être ciblés jusqu’à ton prochain tour.'); } }, // Fumigènes
  'custom-1795880562343': { play: c => { const at3 = c.at(3); c.tempAtk(c.pickCard('quel personnage perd 2 ATK ?', ANY_CHAR), -2); if (at3) c.draw(1); } }, // Désarmement

  /* ---------------- Terre (Marron) ---------------- */
  'MA-089': { abilities: [{ label: 'Blessures égales à ma force', cost: tapSelf, run: c => { if (c.uid) c.hit({ kind: 'card', uid: c.pickCard('quel personnage adverse ?', ENEMY_CHAR) ?? '' }, attackOf(c.s, c.uid)); } }] }, // Bjorn
  'tslich-colonne-arrachee-v1': { play: c => { c.hitChosen(3, c.at(3) ? ANY : ANY_CHAR); } }, // Ruines arrachées
  'tslich-mur-schiste-v1': { play: c => c.prevent(2), abilities: [{ label: 'Prévenir 1 blessure', cost: tapSelf, run: c => c.prevent(1) }] }, // Forteresse d'écailles
  'custom-1791480214686': { // Edwin (Héros)
    power: {
      cost: 1, label: '+1 ATK au Héros (1 volonté)',
      run: c => {
        const sabre = c.s.players[c.me].sabre;
        c.heroAtk(sabre ? 2 : 1);
        if (sabre) c.s.players[c.me].heroNoRiposteTurn = c.s.turn;
      },
    },
  },
  'custom-1791480872156': { // Hans
    triggers: { died: { when: (_s, x) => self(x), run: c => c.marker(c.pickCard('place un marqueur +1/+1 sur un personnage.', ANY_CHAR)) } },
  },
  'custom-1791496169480': { ultimate: c => { c.s.players[c.me].sabre = true; c.log('Le pouvoir d’Edwin donne désormais +2 ATK et ses attaques ne peuvent pas être ripostées.'); } }, // Sabre d'Edwin
  'custom-1791490245024': { staticBonus: (s, uid) => (ownerSpire(s, uid) % 2 === 0 ? { keywords: ['Interception'] } : {}) }, // Légion noire
  'custom-1791492552291': { // Entrainement physique
    play: c => {
      if (c.option('choisis un effet.', ['Marqueur +1/+1 sur un allié', '+2 ATK à ton Héros']) === 0) c.marker(c.pickCard('quel allié ?', ANY_CHAR));
      else c.heroAtk(2);
    },
  },
  'custom-1791496291951': { // Ordre de l'empereur
    play: c => {
      const uid = c.pickCard('quel allié sacrifier ?', MY_CHAR);
      if (!uid) return;
      const atk = attackOf(c.s, uid);
      c.destroy(uid);
      c.hitChosen(atk);
    },
  },
  'custom-1791498061789': { play: c => c.hit(c.enemyHero, 2 + (c.at(5) ? Math.min(3, c.allies(c.me).length) : 0)) }, // Pour Gwendalavir !
  'custom-1791498392068': { // Stratégie militaire
    play: c => {
      const odd = c.odd;
      c.upOrDown();
      if (!odd) return;
      const uid = c.pickCard('redresser un allié ? Il ne pourra pas attaquer ce tour. (facultatif)', { ...MY_CHAR, exhausted: true }, true);
      if (uid) { c.untap(uid); c.s.cards[uid].noAttackTurn = c.s.turn; }
    },
  },
  'custom-1791547559694': { play: c => { c.token('Frontalier', 4); } }, // De retour à la Citadelle
  'custom-1791661461019': { play: c => { const at2 = c.at(2); c.heroAtk(1); if (at2) { const uid = c.pickCard('quel personnage ?', ANY_CHAR); if (uid) c.hit({ kind: 'card', uid }, heroAttackOf(c.s, c.me)); } } }, // En garde
  'custom-1792611916402': { play: c => { const hero = heroDefOf(c.s, c.me); c.prevent(3 + (hero && /edwin/i.test(hero.name) && !c.s.players[c.me].heroExhausted ? 1 : 0)); } }, // Parade
  'custom-1793227692104': { play: c => { c.token('Frontalier', c.at(4) ? 2 : 1); } }, // Renforts
  'custom-1793308407060': { play: c => { if (c.at(2)) c.marker(c.pickCard('place un marqueur +1/+1 sur un allié.', ANY_CHAR)); } }, // Chevalière Exemplaire
  'custom-1793564893604': { play: c => c.destroy(c.pickCard('que détruire ?', c.at(5) ? { ...ANY_PERM, nonLegend: true } : { heroes: 'none', kind: 'object', nonLegend: true })) }, // Éboulement
  'custom-1793637230197': { play: c => { c.prevent(6, untilMyNextTurn(c.s, c.me)); c.s.players[c.me].fortress = true; } }, // Forteresse Imprenable
  'custom-1793864092751': { play: c => { if (c.at(2)) c.prevent(2); } }, // Jeune Écuyer

  /* ---------------- Foudre (Jaune) ---------------- */
  'MA-084': { play: c => c.upOrDown(), abilities: [{ label: 'Sacrifier : prochaine blessure +1', cost: sacrificeSelf, run: c => c.damageBonus(1) }] }, // Sphère Graphe
  'proto-ewilan-v1-hero': { power: { cost: 1, label: '1 blessure (1 volonté)', run: c => { c.hitChosen(1); } } }, // Ewilan
  'proto-ewilan-v1-salim': { triggers: { dealtDamage: { when: (_s, x) => self(x), run: c => { if (c.confirm('Salim a infligé des blessures : monter d’une Spire ?')) c.spireBy(1); } } } }, // Salim
  'proto-ewilan-v1-etincelle': { play: c => { c.hitChosen(1); } }, // Étincelle hésitante
  'proto-ewilan-v1-foudre': { play: c => { const at3 = c.at(3); c.hit(c.enemyHero, 3); if (at3) c.spireBy(1); } }, // Foudre
  'proto-ewilan-v1-orage-camille': { play: c => c.split(c.at(5) ? 4 : 2, 2) }, // Orage Fulminant
  'proto-ewilan-v1-signature': { // Colère Aveugle
    play: c => {
      c.hit(c.enemyHero, 4);
      c.hitAll(4, { permanents: true });
    },
  },
  'ewilan-arc-electrique-v1': { play: c => { const at2 = c.at(2); c.hitAll(1, { allies: true }); if (at2) c.hitAll(1, { allies: true, exhaustedOnly: true }); } }, // Arc électrique
  'custom-1791474125996': { play: c => { c.hitChosen(6); } }, // Tonnerre de Zeus
  'custom-1791733290971': { abilities: [{ label: 'Monter ou descendre d’une Spire', cost: tapSelf, run: c => c.upOrDown() }] }, // Chuchoteur
  'custom-1791736039933': { abilities: [{ label: 'Sacrifier : les deux joueurs piochent', cost: sacrificeSelf, run: c => { c.draw(1, c.me); c.draw(1, c.opp); } }] }, // Livres de l'Ordre et du Chaos
  'custom-1791745154991': { cost: (s, uid) => Math.max(1, defOf(s, uid).spire - ownerSpire(s, uid)) }, // Wyrm des Nuées
  'custom-1791997777909': { play: c => { const at2 = c.at(2); c.upOrDown(); if (at2) c.damageBonus(1); } }, // Flux d'énergie
  'custom-1793098590843': { abilities: [{ label: 'Sacrifier : 1 blessure', cost: sacrificeSelf, run: c => { c.hitChosen(1); } }] }, // Eclair abrupt
  'custom-1793227975888': { // Surcharge Orageuse
    play: c => { const { dealt } = c.hitChosen(2, ANY_CHAR, 'inflige 2 blessures à quel allié ?'); if (dealt > 2) c.becomeEternal(true); },
    abilities: [{ label: '1 blessure', cost: tapSelf, run: c => { c.hitChosen(1); } }],
  },
  'custom-1793557585607': { // Catalyseur en surtension (son Ultime le pose sur le terrain, comme toute légendaire permanente)
    abilities: [{ label: 'Prochaine blessure +1', cost: tapSelf, run: c => c.damageBonus(1) }],
  },
  'custom-1793720558845': { play: c => { const at3 = c.at(3); c.prevent(2); if (at3) c.hitChosen(2); } }, // Paratonnerre improvisé
  'custom-1793721180797': { // Éveilleur de foudre
    play: c => {
      if (!c.at(4)) return;
      const p = c.s.players[c.me];
      const [uid] = c.pickCards('récupère une carte Foudre de ta défausse.', p.discard.filter(u => /foudre/i.test(`${defOf(c.s, u).name} ${defOf(c.s, u).subtype}`)), 1, 1);
      if (uid) c.move(uid, 'hand');
    },
  },
  'custom-1793913187264': { // Alignement astral
    play: c => {
      const p = c.s.players[c.me];
      if (p.tiersTurn === c.s.turn && p.tiersCount >= 2) {
        c.spireTo(c.option('deux effets Spire activés : choisis ta Spire.', ['0', '1', '2', '3', '4', '5', '6']));
        c.draw(1);
      } else c.spireBy(1);
    },
  },
  'custom-1794089728125': { play: c => { const { dealt } = c.hitChosen(2); if (dealt > 2) c.draw(1); } }, // Écho des étoiles

  /* ---------------- Ombre (Violet) ---------------- */
  'tslich-hero-verrou-v1': { // Ts'lich, maître du verrou (Héros)
    triggers: {
      touchedSpire: {
        when: (s, x) => x.event.byPlayer === x.owner && s.players[x.owner].heroTriggerTurn !== s.turn && !s.players[x.owner].heroExhausted,
        run: c => {
          if (!c.confirm('tu as touché à la Spire adverse : engager ton Héros pour créer un jeton Raï 1/1 Fonceur ?')) return;
          c.s.players[c.me].heroExhausted = true;
          c.s.players[c.me].heroTriggerTurn = c.s.turn;
          c.token('Éclaireur Raï');
        },
      },
    },
  },
  'tslich-incarnation-signature-v1': { // Jamais mieux servi que par soi-même
    canPlay: (s, uid) => (faceDownLegends(s, s.cards[uid].owner) - (s.cards[uid].flipped ? 1 : 0) >= 1 ? null : 'Il faut contrôler un autre légendaire face cachée.'),
    play: c => { const def = setCardByName('Ts’lich du Verrou'); if (def) c.copyToken(def); },
  },
  'tslich-avatar-token-v1': { locksEnemySpire: true }, // Ts'lich du Verrou : l'adversaire ne bouge plus dans les Spires
  'custom-1793994311154': { triggers: { spireChanged: { when: (_s, x) => x.event.player === other(x.owner), run: c => c.hit(c.enemyHero, 1) } } }, // Ts'lich
  'tslich-sphere-graphe-v1': { // Sphère graphe ts'lich
    abilities: [{
      label: 'Monter ou descendre d’une Spire (piocher avec 2 Sphères)', cost: tapSelf,
      run: c => {
        const others = c.board(c.me).filter(u => u !== c.uid && named(c.s, u, 'Sphère graphe ts'));
        if (others.length) c.draw(1); else c.upOrDown();
      },
    }],
  },
  'tslich-meneur-cohorte-v1': { // Meneur de cohorte
    triggers: {
      entered: {
        when: (s, x) => x.event.player === x.owner && !!x.uid && x.event.uid !== x.uid && !!x.event.uid && /raï/i.test(defOf(s, x.event.uid).subtype)
          && s.cards[x.event.uid].keywords.includes('Fonceur') && s.cards[x.uid].onceTurn !== s.turn,
        run: c => { if (c.uid && c.s.cards[c.uid]) { c.s.cards[c.uid].onceTurn = c.s.turn; c.tempAtk(c.uid, 1); } },
      },
    },
  },
  'tslich-deplacement-cohorte-v1': { // Déplacement de cohorte
    play: c => c.becomeEternal(),
    triggers: {
      targetedMana: {
        when: (s, x) => x.event.byPlayer === x.owner && !!x.uid && s.cards[x.uid]?.zone === 'board',
        run: c => c.token('Éclaireur Raï'),
      },
    },
  },
  'tslich-griffe-imagination-v1': { // Griffe dans l'Imagination
    play: c => {
      const at5 = c.at(5);
      c.upOrDown();
      if (at5) c.tap(c.pickCard('quelle légendaire de l’Imagination adverse ne se redressera pas au début du tour suivant ?', { heroes: 'none', side: 'enemy', kind: 'mana', test: u => isLegendDef(defOf(c.s, u)) }), true);
    },
  },
  'tslich-corruption-silencieuse-v1': { // Corruption silencieuse
    play: c => {
      const uid = c.pickCard('quelle carte de l’Imagination adverse corrompre ?', { heroes: 'none', side: 'enemy', kind: 'mana' });
      if (!uid) return;
      c.s.cards[uid].corrupted = { by: c.me, until: untilMyNextTurn(c.s, c.me) };
      c.log(`${c.cardName(uid)} est corrompue : l’utiliser comme volonté inflige 2 blessures.`);
      c.targetedMana();
    },
  },
  'tslich-douleur-volonte-v1': { play: c => { const at3 = c.at(3); c.hitChosen(at3 ? 3 : 2); if (at3) c.upOrDown(); } }, // La douleur nourrit la Volonté
  'custom-1791476897703': { play: c => { c.s.players[c.me].spireWatch.push({ amount: 3, until: untilMyNextTurn(c.s, c.me) }); c.log('Jusqu’à ton prochain tour, chaque changement de Spire adverse lui inflige 3 blessures.'); } }, // Prison des Spires
  'custom-1791588836135': { // Pertes Acceptables
    play: c => {
      const at1 = c.at(1);
      c.draw(1);
      if (!at1) return;
      const rai = c.pickCard('sacrifie un Raï.', { ...MY_CHAR, test: u => /raï/i.test(defOf(c.s, u).subtype) });
      if (!rai) return;
      c.destroy(rai);
      const victim = c.pickCard('ton adversaire sacrifie un de ses personnages.', { ...ENEMY_CHAR, test: () => true }, false, c.opp);
      c.destroy(victim);
    },
  },
  'custom-1791736171572': { // Asservissement
    play: c => {
      // Comparer sa Spire à celle de l'adversaire, c'est interagir avec ses Spires (Héros Ts'lich).
      c.touchedSpire();
      if (c.spire <= c.s.players[c.opp].spire) return c.log('Ta Spire n’est pas plus haute que celle de l’adversaire : pas d’effet.');
      const at4 = c.at(4);
      const uid = c.pickCard('quel personnage adverse engager ?', ENEMY_CHAR);
      if (!uid) return;
      c.tap(uid);
      if (at4) c.hit(c.enemyHero, attackOf(c.s, uid), true);
    },
  },
  'custom-1791736219148': { play: c => { if (c.confirm('monter d’une Spire ?')) c.spireBy(1); c.spireBy(-1, c.opp); } }, // Revanche
  'custom-1791999265558': { // Mercenaire du chaos
    triggers: {
      attacked: {
        when: (s, x) => self(x) && s.players[x.owner].spire >= 3,
        run: c => { const uid = c.pickCard('inflige 1 blessure à un allié adverse (+1 s’il est déjà blessé).', ENEMY_CHAR); if (uid) c.hit({ kind: 'card', uid }, c.s.cards[uid].damage > 0 ? 2 : 1); },
      },
    },
  },
  'custom-1792611948348': { play: c => c.prevent(c.at(3) ? 3 : 2) }, // Blindage
  'custom-1792612322268': { play: c => c.hit(c.enemyHero, 2 + c.faceDown(c.opp)) }, // Rage ts'lich
  'custom-1793132775199': { // Abîmer les Spires
    play: c => {
      const uid = c.pickCard('quelle légendaire adverse (non signature) retourner face cachée ?', { heroes: 'none', side: 'enemy', kind: 'mana', test: u => !c.s.cards[u].flipped && isLegendDef(defOf(c.s, u)) && !/signature/i.test(defOf(c.s, u).subtype) });
      if (uid) { c.s.cards[uid].flipped = true; c.log(`${c.cardName(uid)} est retournée face cachée.`); c.targetedMana(); }
    },
  },
  'custom-1794253543105': { play: c => { c.s.players[c.me].spireLockUntil = untilMyNextTurn(c.s, c.me); c.log('Personne ne peut bouger dans les Spires jusqu’à la fin du tour adverse.'); } }, // Verrou dans les Spires

  /* ---------------- Nouvelles cartes (Marchombres, Dagues…) ---------------- */
  'ELL-DAG-02': { abilities: [daggerAbility] }, // Dague (Objet)
  'custom-1796683933790': { play: c => c.becomeEternal(), abilities: [daggerAbility] }, // Dague (Dessin de base, reste en jeu)
  'ELL-DAG-03': { // Apprentie marchombre
    abilities: [{
      label: 'Sacrifier une Dague', cost: tapSelf,
      condition: (s, uid) => (daggerCount(s, s.cards[uid].owner) ? null : 'Tu n’as pas de Dague.'),
      run: c => { const d = pickDagger(c, 'quelle Dague sacrifier ?'); if (d) sacrificeDagger(c, d); },
    }],
  },
  'ELL-DAG-04': { // Ceinture de lames
    abilities: [{
      label: 'Créer une Dague (piocher avec 2 Ceintures)', cost: tapSelf,
      run: c => {
        if (c.board(c.me).some(u => u !== c.uid && named(c.s, u, 'Ceinture de lames'))) return c.draw(1);
        if (daggerCount(c.s, c.me) < 3) createDagger(c); else c.log('Tu contrôles déjà 3 Dagues.');
      },
    }],
  },
  'ELL-DAG-05': { play: c => { const at1 = c.at(1); c.hitChosen(2); if (at1) createDagger(c); } }, // Point faible
  'ELL-DAG-06': { // Chasse silencieuse
    play: c => {
      const odd = c.odd;
      c.s.players[c.me].chasseTurn = c.s.turn;
      c.log('Ce tour-ci, chaque Personnage adverse détruit par une Dague fait piocher une carte.');
      if (!odd) return;
      const d = pickDagger(c, 'sacrifier une Dague (+1 blessure) ? (facultatif)', true);
      if (d) sacrificeDagger(c, d, 1);
    },
  },
  'ELL-DAG-07': { // Course sur les toits
    play: c => {
      const at2 = c.at(2);
      c.upOrDown();
      if (at2) { c.s.players[c.me].daggersNoInterceptTurn = c.s.turn; c.log('Jusqu’à la fin du tour, tes Dagues ignorent Interception.'); }
    },
  },
  'ELL-DAG-08': { play: precision, ultimate: precision }, // Précision des Marchombres
  'MAR-MVT-01': { // Coureur des toits
    triggers: { attacked: { when: (_s, x) => self(x), run: c => { if (c.uid && c.s.cards[c.uid]?.zone === 'board') { c.bounce(c.uid); c.log('Coureur des toits revient dans ta main.'); } } } },
  },
  'MAR-MVT-02': { // Envol
    play: c => { for (const u of c.board(c.me)) if (isAlly(c.s, u)) c.untap(u); c.log('Tes Personnages peuvent attaquer une deuxième fois ce tour.'); },
  },
  'custom-1796680390508': { // Assassinat parfait
    play: c => {
      const uid = c.pickCard('détruire quel personnage adverse non légendaire ?', { ...ENEMY_CHAR, nonLegend: true });
      if (!uid) return;
      const hp = healthOf(c.s, uid);
      c.destroy(uid);
      c.hit(c.enemyHero, hp, true);
    },
  },
  'custom-1796681086878': { // Sac marchombre
    canPlay: (s, uid) => (faceDownLegends(s, s.cards[uid].owner) - (s.cards[uid].flipped ? 1 : 0) >= 1 ? null : 'Il faut une carte retournée dans ta zone de volonté.'),
    play: c => c.log('Le Sac marchombre arrive en jeu : tes prochaines Dagues peuvent y devenir des compteurs.'),
  },
  'custom-1796571917269': { // Marchand
    abilities: [{ label: 'Détruire un objet non légendaire', cost: tapSelf, run: c => c.destroy(c.pickCard('détruire quel objet non légendaire ?', { heroes: 'none', kind: 'object', nonLegend: true })) }],
  },
  'custom-1796573889805': { // Blocage précis
    play: c => {
      const odd = c.odd;
      c.prevent(2);
      if (odd && c.ref.defId) c.s.players[c.me].blocage = { turn: c.s.turn, defId: c.ref.defId };
    },
    triggers: {
      prevented: {
        run: c => {
          const sp = c.s.players[c.opp].spire;
          const pick = c.option('2 blessures prévenues : faire monter ou descendre l’adversaire d’une Spire ?', ['Le faire monter', 'Le faire descendre', 'Ne rien faire'], [sp >= RULES.spireMax, sp <= RULES.spireMin, false]);
          if (pick < 2) c.spireBy(pick === 0 ? 1 : -1, c.opp);
        },
      },
    },
  },
  'custom-1796679721272': { // Chute contrôlée
    play: c => {
      const at5 = c.at(5);
      c.spireTo(0);
      c.untap(c.pickCard('redresser une de tes cartes de volonté ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true));
      if (at5) c.draw(2);
    },
  },

  /* ---------------- Nouvelles cartes du 9 décembre ---------------- */
  'custom-1793565190212': { abilities: [daggerAbility] }, // Dague (jeton)
  'custom-1791495622770': { manual: 'Texte en cours de réécriture : effet à appliquer à la main.' }, // Alarme de Merwyn
  'custom-1791735655662': { staticBonus: (s, uid) => ({ atk: ownerSpire(s, uid) }) }, // Goule : ATK = niveau de Spire
  'custom-1791733163959': { // Gommeur
    abilities: [{
      label: 'Bloquer la capacité d’un Dessin Éternel', cost: tapSelf, quick: true,
      run: c => {
        const pend = c.s.pending;
        const isEternalDrawing = (u: string) => !!c.s.cards[u] && c.s.cards[u].zone === 'board' && c.s.cards[u].eternal && categoryOf(defOf(c.s, u)) === 'drawing';
        // En réponse à la capacité d'un Dessin Éternel : il est détruit.
        if (pend?.kind === 'respond' && pend.ability && pend.uid && isEternalDrawing(pend.uid)) { c.log(`${c.cardName(pend.uid)} est détruit en réponse à sa capacité.`); c.destroy(pend.uid); return; }
        const uid = c.pickCard('quel Dessin Éternel ne pourra pas utiliser sa capacité à son prochain tour ?', { heroes: 'none', kind: 'permanent', test: isEternalDrawing });
        if (!uid) return;
        const owner = c.s.cards[uid].owner;
        c.s.cards[uid].noAbilityTurn = owner === c.s.active ? c.s.turn + 2 : c.s.turn + 1;
        c.log(`${c.cardName(uid)} ne pourra pas utiliser sa capacité à son prochain tour.`);
      },
    }],
  },
  'custom-1796573004450': { // Chargez
    play: c => {
      c.draw(1);
      c.s.players[c.me].heroExhausted = false;
      for (const u of c.board(c.me)) if (isAlly(c.s, u)) c.s.cards[u].exhausted = false;
      c.log('Ton Héros et tes personnages se redressent.');
    },
  },
  'custom-1796825592130': { // Héritage de Merwyn
    play: c => { c.prevent(2); c.s.players[c.me].preventDrawingBonus = { turn: c.s.turn, amount: 1 }; },
  },
  'custom-1796826310383': { // Adrénaline
    play: c => {
      const at3 = c.at(3);
      c.s.players[c.me].foudreBonusTurn = c.s.turn;
      c.log('Jusqu’à la fin du tour, tes Dessins Foudre infligent 1 blessure de plus.');
      if (at3) c.untap(c.pickCard('redresser une carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true));
    },
  },
  'custom-1796826483188': { // Bouclier Humain (Spire paire : texte provisoire, non codé)
    play: c => {
      const uid = c.pickCard('quel personnage redresser et protéger (Interception) ?', MY_CHAR);
      if (!uid) return;
      c.untap(uid);
      if (!c.s.cards[uid].keywords.includes('Interception')) c.s.cards[uid].keywords.push('Interception');
      c.log(`${c.cardName(uid)} gagne Interception.`);
    },
  },
  'custom-1796826884771': { // Prison de lumière
    play: c => {
      const high = c.high;
      const uid = c.pickCard('quel permanent adverse ne pourra ni attaquer ni utiliser ses capacités à son prochain tour ?', ENEMY_PERM);
      if (uid) {
        const next = c.s.active === c.me ? c.s.turn + 1 : c.s.turn;
        c.s.cards[uid].noAttackTurn = next;
        c.s.cards[uid].noAbilityTurn = next;
        c.log(`${c.cardName(uid)} est emprisonné jusqu’à la fin du prochain tour adverse.`);
      }
      if (high) c.untap(c.pickCard('redresser une carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true));
    },
  },
  'custom-1796827184620': { // Champ de protection magnétique
    triggers: {
      heroDamaged: {
        when: (s, x) => x.event.player === x.owner && !!x.uid && s.cards[x.uid]?.zone === 'board' && s.players[x.owner].spire >= 3 && s.players[x.owner].spire <= 5,
        run: c => c.hit(c.enemyHero, 1, true, true),
      },
    },
  },

  /* ---------------- Neutre (Gris) ---------------- */
  'custom-1792498092051': { abilities: [{ label: 'Sacrifier : monter ou descendre', cost: sacrificeSelf, run: c => c.upOrDown() }] }, // Fragment (Spire)
  'custom-1793469631186': { abilities: [{ label: 'Sacrifier : +1 volonté', cost: sacrificeSelf, run: c => c.tempMana(1) }] }, // Fragment (mana)
};

/* Cartes sans effet à programmer (Personnages simples, jetons) : rien à faire. */
for (const id of ['tslich-guerrier-rai-v1', 'custom-1791467569845', 'custom-1791491001481', 'custom-1791546371691', 'custom-1791735564638', 'custom-1791738420106', 'custom-1794088287909']) S[id] ??= {};

export const SCRIPTS_BY_ID: Record<string, CardScript> = S;

/* Secours par nom (si l'id d'une carte change dans le deckbuilder). */
import set1 from '../data/set1.json';
const norm = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").toLowerCase().trim();
export const SCRIPTS_BY_NAME: Record<string, CardScript> = {};
for (const c of set1.cards) if (S[c.id] && !SCRIPTS_BY_NAME[norm(c.name)]) SCRIPTS_BY_NAME[norm(c.name)] = S[c.id];

export const isAllyUid = isAlly;
