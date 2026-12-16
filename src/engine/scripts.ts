/* ==========================================================================
   Effets programmés des cartes du set « D'un monde à l'autre ».
   Une entrée par carte (clé : id de la carte dans le deckbuilder ; le nom
   sert de secours si l'id change). Voir effects.ts pour le contexte « c ».
   ========================================================================== */

import type { GameState, PlayerIndex } from './types';
import type { Ctx, TargetFilter } from './effects';
import { scriptOf } from './effects';
import type { GameEvent } from './core';
import { attackOf, categoryOf, createToken, log, hasKeyword, manaAvailable, payMana, recordPlayed, defOf, faceDownLegends, healthOf, heroAttackOf, heroDefOf, isAlly, untilMyNextTurn } from './core';
import { isLegendDef, plainText } from './keywords';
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
  /** Ses attaques ne sont pas ripostées (Ellana Caldin). */
  noRiposte?: boolean;
  /** Jouable même terrain plein, car elle ne restera pas en jeu (Sphère graphe ts'lich en mode pioche). */
  leavesWhenFull?: (s: GameState, uid: string) => boolean;
  /** Légendaire qui se pose elle-même sur le terrain dans son Ultime (Jamais sans mes lames). */
  placesItself?: boolean;
  /** Ellana Caldin : ciblée par un Dessin adverse, peut remonter en main. */
  dodgeWhenTargeted?: boolean;
  /** « Lorsque j'attaque » appliqué tout de suite, AVANT les blessures du combat (Pince des Mers). */
  onAttackNow?: (state: GameState, uid: string) => void;
  /** Légendaire qui s'attache au Héros au lieu d'aller sur le terrain (Sabre d'Edwin). */
  attachToHero?: boolean;
  /** L'adversaire ne peut pas bouger dans les Spires tant que cette carte est en jeu. */
  locksEnemySpire?: boolean;
  /** Jouable en Réaction sous condition (Ordre de l'empereur en Hautes Spires). */
  quickWhen?: (s: GameState, uid: string) => boolean;
  /** Bonus donné aux autres cartes de son camp (Monolithe : vos Raïs +1 ATK). */
  aura?: (s: GameState, source: string, target: string) => { atk?: number };
  /** Jamais sans mes lames : les jetons Dague ne prennent pas d'emplacement. */
  daggersFree?: boolean;
  /** Peut attaquer un personnage redressé (Ts'lich en Hautes Spires) ; la cible est alors engagée. */
  canAttackUntapped?: (s: GameState, uid: string) => boolean;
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
const sacrificeSelf: Ability['cost'] = { sacrifice: true };
const manaLeft = (c: Ctx) => manaAvailable(c.s, c.me);
const payOne = (c: Ctx) => payMana(c.s, c.me, 1);
const hasKw = (c: Ctx, uid: string, k: string) => hasKeyword(c.s, uid, k);
const tapSelf: Ability['cost'] = { tap: true };

/** Détruire un allié épuisé adverse ; au palier indiqué, n'importe quel allié adverse (épuisé d'abord). */


/* ---------- Dagues (Marchombres) ---------- */

/** Une Dague : le sous-type ou le nom « Dague… » (jeton Dague, Dague Marchombre, Dessin Dague). */
const isDagger = (s: GameState, uid: string) => /dague/i.test(defOf(s, uid).subtype) || /^dague\b/i.test(defOf(s, uid).name.trim());
/** Jamais sans mes lames (sa copie en jeu) : elle garde les Dagues en marqueurs. */
const JSML = 'custom-1796681086878';
const lamesHolder = (s: GameState, p: PlayerIndex) => s.players[p].board.find(u => defOf(s, u).id.startsWith(JSML));
const daggerCount = (s: GameState, p: PlayerIndex) => {
  const holder = lamesHolder(s, p);
  return s.players[p].board.filter(u => isDagger(s, u)).length + (holder ? s.cards[holder].daggerStock ?? 0 : 0);
};

/** « Créez un jeton Dague » (un marqueur sur Jamais sans mes lames si elle est en jeu). */
function createDagger(c: Ctx) {
  const holder = lamesHolder(c.s, c.me);
  if (holder) {
    const card = c.s.cards[holder];
    card.daggerStock = (card.daggerStock ?? 0) + 1;
    c.log(`Une Dague rejoint Jamais sans mes lames (${card.daggerStock} Dague${card.daggerStock > 1 ? 's' : ''}).`);
    return;
  }
  createToken(c.s, c.me, setCardById('custom-1793565190212') ?? tokenDef('Dague'));
}

/** Finesse X : créer X jetons Dague, ou sacrifier X Dagues (autant qu'on en a, jusqu'à X), ou rien. */
function finesse(c: Ctx, n: number) {
  if (n <= 0) return;
  const have = daggerCount(c.s, c.me);
  const pick = c.option(`Finesse ${n} :`, [`Créer ${n} jeton${n > 1 ? 's' : ''} Dague`, `Sacrifier ${Math.min(n, have) || n} Dague${n > 1 ? 's' : ''}`, 'Ne rien faire'], [false, have === 0, false]);
  if (pick === 0) for (let i = 0; i < n; i++) createDagger(c);
  else if (pick === 1) for (let i = 0; i < n; i++) { const d = pickDagger(c, `quelle Dague sacrifier (${i + 1}/${n}) ?`); if (!d) break; sacrificeDagger(c, d); }
}

const pickDagger = (c: Ctx, prompt: string, optional = false) =>
  c.pickCard(prompt, { heroes: 'none', side: 'mine', kind: 'permanent', test: u => isDagger(c.s, u) || (defOf(c.s, u).id.startsWith(JSML) && (c.s.cards[u].daggerStock ?? 0) > 0) }, optional);

/** Blessures d'une Dague sacrifiée : 2 (mot-clé Dague) ; l'ancien Dessin Dague garde 1, +2 par Dague déjà sacrifiée ce tour. */
function daggerDamage(c: Ctx, defText: string): number {
  if (/dague\s*\(/i.test(plainText(defText))) return 2;
  const p = c.s.players[c.me];
  if (p.daggersTurn !== c.s.turn) { p.daggersTurn = c.s.turn; p.daggersCount = 0; }
  return 1 + 2 * p.daggersCount;
}

/** Blessures de la Dague (après le sacrifice) : Héros ou personnage épuisé (redressé aussi avec Danse des Lames). */
function daggerStrike(c: Ctx, amount: number, opts: { tiers?: boolean; drawOnKill?: boolean } = {}) {
  const s = c.s;
  const p = s.players[c.me];
  const any = p.daggersAnyTurn === s.turn;
  // Une Dague ne peut pas viser un personnage Inciblable (Chuchoteur…).
  const target = c.pick(`la Dague sacrifiée inflige ${amount} blessure${amount > 1 ? 's' : ''} à quelle cible ?`, { kind: 'ally', test: u => (any || s.cards[u].exhausted) && !hasKeyword(s, u, 'Inciblable') });
  if (!target) return;
  const victim = target.kind === 'card' && isAlly(s, target.uid) ? target.uid : null;
  const enemyVictim = !!victim && s.cards[victim].owner === c.opp;
  c.hit(target, amount, p.daggersNoInterceptTurn === s.turn);
  const killed = !!victim && (!s.cards[victim] || s.cards[victim].zone !== 'board');
  if (!killed) return;
  // Dague Marchombre (Spire paire) : 2 jetons Dague si elle détruit un personnage.
  if (opts.tiers && c.even) finesse(c, 2);
  if (enemyVictim && opts.drawOnKill) c.draw(1);
}

/** Sacrifie une Dague puis fait ses blessures. */
function sacrificeDagger(c: Ctx, uid: string, bonus = 0, opts: { drawOnKill?: boolean } = {}) {
  const s = c.s;
  const def = defOf(s, uid);
  // Une Dague gardée sur Jamais sans mes lames : on consomme un marqueur.
  if (def.id.startsWith(JSML)) {
    const card = s.cards[uid];
    if (!card || !(card.daggerStock ?? 0)) return;
    card.daggerStock! -= 1;
    s.players[c.me].sacrificedTurn = s.turn;
    recordPlayed(s, c.me, card.defId, 'sacrifice', `Dague · ${2 + bonus} blessures`);
    c.log(`Jamais sans mes lames : une Dague est utilisée (reste ${card.daggerStock}).`);
    daggerStrike(c, 2 + bonus, { drawOnKill: opts.drawOnKill });
    return;
  }
  const amount = daggerDamage(c, def.text) + bonus;
  if (!/dague\s*\(/i.test(plainText(def.text))) s.players[c.me].daggersCount += 1;
  const tiers = /spire\s+paire/i.test(plainText(def.text));
  recordPlayed(s, c.me, s.cards[uid].defId, 'sacrifice', `${amount} blessure${amount > 1 ? 's' : ''}`);
  c.destroy(uid);
  s.players[c.me].sacrificedTurn = s.turn;
  daggerStrike(c, amount, { tiers, drawOnKill: opts.drawOnKill });
}

/** Sacrifier un de ses permanents : une Dague fait ses blessures, le reste est détruit. */
function sacrificePermanent(c: Ctx, uid: string) {
  if (isDagger(c.s, uid) || (defOf(c.s, uid).id.startsWith(JSML) && (c.s.cards[uid].daggerStock ?? 0) > 0 && c.confirm('utiliser une Dague de Jamais sans mes lames plutôt que la carte ?'))) return sacrificeDagger(c, uid);
  c.destroy(uid);
  c.s.players[c.me].sacrificedTurn = c.s.turn;
}

/** Une Dague sacrifiée hors d'un effet (elle devait remonter en main) : ses blessures. */
const daggerSacrificedTrigger = { sacrificed: { run: (c: Ctx) => daggerStrike(c, c.def ? daggerDamage(c, c.def.text) : 2, { tiers: /spire\s+paire/i.test(plainText(c.def?.text ?? '')) }) } };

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
  'MA-002': { play: c => { c.hitChosen(1); } }, // Flammèche
  'MA-009': { play: c => { c.hitChosen(2); c.s.players[c.me].flammecheBonusTurn = c.s.turn; c.log('Jusqu’à la fin du tour, tes Flammèche infligent 1 blessure de plus.'); } }, // Brasier
  'MA-010': { play: c => c.hit(c.enemyHero, 2 + (c.high ? c.faceDown() : 0)) }, // Feux Follets
  'tslich-eclaireur-rai-v1': { // Berserker Raï
    play: c => {
      if (!c.at(4) || !c.uid || c.s.cards[c.uid]?.zone !== 'board') return;
      c.tempAtk(c.uid, 1);
      if (c.s.cards[c.uid].keywords.includes('Fonceur')) return;
      c.s.cards[c.uid].keywords.push('Fonceur');
      // Il arrive avec Fonceur : les Meneurs de cohorte en jeu gagnent +1 ATK (leur déclencheur d'arrivée l'a raté).
      for (const u of c.board(c.me)) if (u !== c.uid && c.s.cards[u]?.defId && defOf(c.s, u).id === 'tslich-meneur-cohorte-v1') c.tempAtk(u, 1);
    },
  },
  'tslich-pas-cote-tactique-v1': { play: c => { const at3 = c.at(3); c.s.players[c.me].nextCharBuff = { turn: c.s.turn, fonceur: true, atk: 0 }; c.log('Le prochain Personnage joué ce tour gagne Fonceur.'); if (at3) c.untap(c.pickCard('redresser une carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true)); } }, // Pas sur le côté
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
  'custom-1793401145416': { play: c => { const at5 = c.at(5); c.destroy(c.pickCard(at5 ? 'détruis le personnage de ton choix.' : 'détruis quel personnage (coût 1 ou moins) ?', at5 ? ANY_CHAR : { ...ANY_CHAR, test: u => defOf(c.s, u).spire <= 1 })); } }, // Météore céleste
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
      c.upOrDown();
      if (c.s.players[c.me].attackedTurn !== c.s.turn) return;
      const [d] = c.pickCards('défausse une carte, puis pioche.', c.s.players[c.me].hand, 1, 1);
      if (d) { c.discard(d); c.draw(1); }
    },
  },
  'custom-1793562429885': { play: c => c.hitAll(2, { heroes: true, allies: true }) }, // Souffle du Gardien
  'custom-1793612441590': { triggers: { discarded: { when: (_s, x) => self(x), run: c => { c.hitChosen(1); } } } }, // Compagnon de Braise
  'custom-1793622338734': { play: c => { if (c.odd) { c.s.players[c.opp].noReactionTurn = c.s.turn; c.log('Ton adversaire ne peut pas jouer de Réaction ce tour.'); } c.hit(c.enemyHero, 2); } }, // Sapience Dévorante (le blocage passe avant les blessures)
  'custom-1794130424116': { // À tout prix
    play: c => {
      const uid = c.pickCard('quelle légendaire retourner face cachée ?', { heroes: 'none', side: 'mine', kind: 'mana', test: u => !c.s.cards[u].flipped && isLegendDef(defOf(c.s, u)) });
      if (uid) c.s.cards[uid].flipped = true;
      c.tempMana(1);
      c.draw(1);
    },
  },
  'custom-1796292956551': { play: c => { const odd = c.odd; c.tempAtk(c.pickCard('quel personnage gagne +1 ATK ?', ANY_CHAR), 1); if (odd && c.faceDown()) c.tempAtk(c.pickCard(`quel personnage gagne +${c.faceDown()} ATK (légendaires face cachée) ?`, ANY_CHAR), c.faceDown()); } }, // Esprit combatif
  'custom-1791733449502': { power: { cost: 1, label: 'Main vide : piocher (1 volonté)', run: c => { if (c.s.players[c.me].hand.length === 0) c.draw(1); else c.log('Ta main n’est pas vide : pas de pioche.'); } } }, // Arkamentaï (Héros)

  /* ---------------- Eau (Bleu) ---------------- */
  'MA-022': { play: c => c.hit(c.enemyHero, Math.max(0, 4 - c.spire)) }, // Courant rebelle
  'MA-029': { play: c => { const at4 = c.at(4); c.spireBy(-1, c.me); c.spireBy(-1, c.opp); if (at4) { c.spireBy(-2, c.me); c.spireBy(-2, c.opp); } } }, // Mer calme
  'MA-030': { play: c => { if (c.high) c.hitChosen(2); } }, // Pris dans les courants (Hautes Spires)
  'MA-092': { // Maniel
    staticBonus: (s, uid) => (ownerSpire(s, uid) % 2 === 0 ? { atk: 1, hp: 1 } : {}),
    triggers: { killed: { when: (_s, x) => self(x) && x.event.amount === 1, run: c => { if (c.uid && c.s.cards[c.uid]) c.s.cards[c.uid].untapAtEnd = true; } } },
  },
  'MA-094': { abilities: [{ label: 'Gagner des PV (niveau de Spire)', cost: tapSelf, run: c => c.gain(c.s.players[c.me].spire) }] }, // Artis Valpierre
  'proto-ewilan-v1-courant': { play: c => c.prevent(2), cost: (s, uid) => Math.max(0, defOf(s, uid).spire - (ownerSpire(s, uid) === 3 ? 1 : 0)) }, // Mur d'eau
  'custom-1791480317487': { // Maître Duom (Héros) : 6 cartes en main après la pioche → une Spire de plus
    triggers: {
      turnStart: {
        when: (s, x) => x.event.player === x.owner && s.players[x.owner].turnsPlayed > 1 && s.players[x.owner].hand.length === 6,
        run: c => { if (c.confirm('tu as 6 cartes en main : monter d’une Spire supplémentaire ?')) c.spireBy(1); },
      },
    },
  },
  'custom-1791483154577': { abilities: [{ label: 'Sacrifier : +2 volonté au prochain Dessin Éternel', cost: sacrificeSelf, run: c => { c.s.players[c.me].chroniquesTurn = c.s.turn; c.log('Le prochain Dessin qui devient Éternel ce tour donne 2 volonté.'); } }] }, // Chroniques
  'custom-1793118825990': { play: c => { for (const u of c.board(c.opp)) c.tap(u, true); } }, // Nova Hivernale
  'custom-1793119559091': { // Nuage protecteur : Basses Spires, à ma mort, je reviens engagé
    triggers: { died: { when: (s, x) => self(x) && s.players[x.owner].spire <= 2, run: c => { if (c.uid && c.s.cards[c.uid]?.zone === 'discard') { c.returnToBoard(c.uid, true); } } } },
  },
  'custom-1793123596496': { // Figé
    play: c => {
      const high = c.high;
      const uid = c.pickCard('quel personnage ne se redressera pas au début du tour de son propriétaire ?', ANY_CHAR);
      if (uid) { c.s.cards[uid].skipUntap = true; c.log(`${c.cardName(uid)} ne se redressera pas au début du tour de son propriétaire.`); }
      if (high) c.draw(1);
    },
  },
  'custom-1793229301887': { play: c => { if (c.even) c.hitChosen(2); else if (c.odd) c.gain(2); } }, // Pluie réparatrice
  'custom-1793459547448': { play: c => { const drew = c.s.players[c.me].drewByEffectTurn === c.s.turn; c.upOrDown(); if (drew) c.gain(2); } }, // Onde Apaisante
  'custom-1793556638911': { canPlay: (s, uid) => (faceDownLegends(s, s.cards[uid].owner) - (s.cards[uid].flipped ? 1 : 0) >= 1 ? null : 'Il faut contrôler un autre légendaire face cachée.'), play: c => c.split(3 + 2 * c.board(c.me).filter(u => c.s.cards[u].eternal).length, 99) }, // Maelström
  'custom-1793563740740': { play: c => { if (c.faceDown(c.opp) > c.faceDown(c.me)) c.hit(c.enemyHero, 2, true); else c.log('Ton adversaire n’a pas plus de légendaires face cachée : pas de blessures.'); } }, // Braver la tempête
  'custom-1796496844966': { // Boule de feu
    play: c => {
      const at5 = c.at(5);
      c.destroy(c.pickCard('détruis quel personnage adverse épuisé ?', { ...ENEMY_CHAR, exhausted: true }));
      if (at5) return;
      const [d] = c.pickCards('défausse une carte de ta main.', c.s.players[c.me].hand, 1, 1);
      if (d) c.discard(d);
    },
  },
  'custom-1793564281684': { play: c => { const at5 = c.at(5); c.hitChosen(2); if (at5) c.spireBy(-3); } }, // Pluie de grêlons
  'custom-1793702742840': { // Mémoire de la dame
    play: c => {
      const at2 = c.at(2);
      const uid = c.pickCard('retourne face visible une carte de ton Imagination.', { heroes: 'none', side: 'mine', kind: 'mana', test: u => c.s.cards[u].flipped });
      if (uid) { c.s.cards[uid].flipped = false; c.log(`${c.cardName(uid)} est de nouveau face visible.`); }
      if (at2) c.gain(3);
    },
  },
  'custom-1793713012475': { play: c => { if (c.at(2)) c.hitChosen(2); } }, // Nuage Farceur
  'custom-1795778023774': { play: c => { const at0 = c.at(0); c.prevent(1); if (at0) { const p = c.s.players[c.me]; p.minOneTurn = c.s.turn; p.minOneKey = undefined; c.log('Jusqu’à la fin du tour, la cible des blessures prévenues ne descend pas sous 1 PV.'); } } }, // Aide des rêveurs d'Ondiane
  'custom-1796497257293': { play: c => c.draw(1) }, // Fragment d'Éther
  'custom-1794090096285': { manual: 'Cette carte n’a pas de texte dans le deckbuilder.' }, // Franchir l'avalanche

  /* ---------------- Vent (Vert) ---------------- */
  'MA-082': { // Tempête Furieuse : vos renvois en main font renvoyer un permanent à l'adversaire
    play: c => { if (c.ref.defId) c.s.players[c.me].tempeteDefId = c.ref.defId; c.log('Désormais, chaque fois qu’une de tes cartes revient dans ta main, ton adversaire renvoie un permanent dans sa main.'); },
    triggers: { bounced: { run: c => { const uid = c.pickCard('renvoie un de tes permanents dans ta main.', { heroes: 'none', side: 'enemy', kind: 'permanent', test: () => true }, false, c.opp); if (uid) c.bounce(uid); } } },
  },
  'custom-1791495026181': { play: c => c.heroAtk(c.at(3) ? 3 : 2) }, // Légende du Guerrier Absolu
  'custom-1791735341359': {}, // Ours élastique (Arrive épuisé, Interception)
  'custom-1793452540470': { play: c => c.bounce(c.pickCard('renvoie un permanent que tu contrôles dans ta main.', MY_PERM)) }, // Clan d'ogres
  'custom-1793556793976': { power: { cost: 1, label: 'Finesse 1 (1 volonté)', run: c => finesse(c, 1) } }, // Ellana, Fille du Vent (Héros)
  'custom-1793563568044': { abilities: [{ label: 'Redresser une carte de ton Imagination', cost: tapSelf, quick: true, run: c => c.untap(c.pickCard('redresser quelle carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true })) }] }, // Informatrice Furtive (Réaction)
  'custom-1793563603212': { // Pas de l'ombre
    play: c => {
      c.hitChosen(1, ANY_CHAR, 'inflige 1 blessure à quel personnage ?');
      const uid = c.pickCard('renvoyer un de tes permanents en main pour redresser une carte de ton Imagination ? (facultatif)', MY_PERM, true);
      if (!uid) return;
      c.bounce(uid);
      c.untap(c.pickCard('redresser quelle carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true));
    },
  },
  'custom-1793565060123': { play: c => c.bounce(c.pickCard('renvoie un permanent que tu contrôles en main.', MY_PERM)) }, // Vent désorientant
  'custom-1793569815343': { triggers: { killed: { when: (_s, x) => self(x), run: c => c.draw(1) } } }, // Robin des Bois : s'il tue un personnage (en attaquant ou en ripostant), pioche
  'custom-1793612084441': { play: c => { c.s.players[c.me].freePlayTurn = c.s.turn; c.log('Les cartes de ta main sont gratuites jusqu’à la fin du tour.'); } }, // Héritage d'Ellundril
  'custom-1793612908925': { abilities: [{ label: 'Héros +1 ATK, sans riposte', cost: tapSelf, run: c => { c.heroAtk(1); c.s.players[c.me].heroNoRiposteTurn = c.s.turn; } }] }, // Gant d'Ambarinal
  'custom-1793614893355': { // Droit à la Gorge : on choisit d'abord le camp
    play: c => {
      const at4 = c.at(4);
      const sideChars = (p: PlayerIndex) => c.board(p).filter(u => isAlly(c.s, u) && c.targetable(u));
      const mine = sideChars(c.me), theirs = sideChars(c.opp);
      if (!mine.length && !theirs.length) return c.log('Aucun personnage à viser.');
      const pick = c.option(`dans quel camp prendre le personnage avec la plus faible ATK (${at4 ? 'il sera détruit' : 'il retournera dans la main de son propriétaire'}) ?`, ['Camp adverse', 'Mon camp'], [!theirs.length, !mine.length]);
      const chars = pick === 0 ? theirs : mine;
      const min = Math.min(...chars.map(u => attackOf(c.s, u)));
      const lowest = chars.filter(u => attackOf(c.s, u) === min);
      const uid = lowest.length === 1 ? lowest[0] : c.pickCard(`plusieurs personnages ont ${min} ATK : lequel ?`, { heroes: 'none', kind: 'ally', test: u => lowest.includes(u) });
      if (at4) c.destroy(uid); else c.bounce(uid);
    },
  },
  'custom-1793617445972': { play: c => { c.hitChosen(1); } }, // Souffle qui Refuse de Mourir
  'custom-1793713231724': { play: c => c.tap(c.pickCard('quel permanent épuiser ?', ANY_PERM), true) }, // Murmures captivants
  'custom-1793713839259': { play: c => { c.upOrDown(); if (c.s.players[c.me].bouncedToHandTurn === c.s.turn) { c.s.players[c.me].daggersNoInterceptTurn = c.s.turn; c.log('Jusqu’à la fin du tour, tes Dagues ignorent Interception.'); } } }, // Rien ne m'arrête
  'MA-077': { // Piège de flèches
    cost: (s, uid) => defOf(s, uid).spire - (s.players[s.cards[uid].owner].board.some(u => named(s, u, "Gant d'Ambarinal")) ? 1 : 0),
    play: c => c.hit(c.enemyHero, 4),
  },
  'custom-1793828642387': { play: c => { const even = c.even; c.prevent(2); if (even) finesse(c, 1); } }, // Sixième sens
  'custom-1794088876396': { // Anomalie d'Hulm
    play: c => {
      c.destroy(c.pickCard('quel permanent détruire ?', ANY_PERM));
      const p = c.s.players[c.me];
      const hulm = [...p.hand, ...p.deck, ...p.discard].filter(u => named(c.s, u, "Enjôleuse d'Hulm"));
      const [uid] = c.pickCards('jouer gratuitement une Enjôleuse d’Hulm ? (facultatif)', hulm, 0, 1);
      if (uid) c.playFree(uid);
    },
  },
  'custom-1794089058396': { triggers: { played: { when: (s, x) => isMine(x.owner)(x) && Math.max(x.event.amount ?? 0, x.event.defId ? s.defs[x.event.defId]?.spire ?? 0 : 0) >= 2 && x.event.uid !== x.uid, run: c => c.marker(c.uid) } } }, // Enjôleuse d'Hulm Géante (coût de la carte, même réduit : Wyrm des Nuées compte)
  'custom-1794130432812': { play: c => { const uid = c.pickCard('quel allié ? Tu te places sur la Spire égale à son ATK.', MY_CHAR); if (uid) c.spireTo(attackOf(c.s, uid)); } }, // Lien naturel
  'custom-1794253465480': { // Fumigènes (Objet) : permanents inciblables, sacrifié au début de mon prochain tour
    play: c => { c.s.players[c.me].untargetableUntil = untilMyNextTurn(c.s, c.me); c.log('Tes permanents ne peuvent pas être ciblés jusqu’à ton prochain tour.'); },
    triggers: { turnStart: { when: (s, x) => x.event.player === x.owner && !!x.uid && s.cards[x.uid]?.zone === 'board', run: c => { if (c.uid) { c.log('Fumigènes se dissipe.'); sacrificePermanent(c, c.uid); } } } },
  },
  'custom-1795880562343': { play: c => { const at3 = c.at(3); c.tempAtk(c.pickCard('quel personnage perd 2 ATK ?', ANY_CHAR), -2); if (at3) c.draw(1); } }, // Désarmement

  /* ---------------- Terre (Marron) ---------------- */
  'MA-089': { abilities: [{ label: 'Blessures égales à mon ATK (perso adverse redressé)', cost: tapSelf, run: c => { if (!c.uid) return; const t = c.pickCard('quel personnage adverse redressé ?', { ...ENEMY_CHAR, test: u => !c.s.cards[u].exhausted }); if (t) c.hit({ kind: 'card', uid: t }, attackOf(c.s, c.uid)); } }] }, // Bjorn Wil'Wayard
  'tslich-colonne-arrachee-v1': { play: c => { c.hitChosen(3, c.at(3) ? ANY : ANY_CHAR); } }, // Ruines arrachées
  'tslich-mur-schiste-v1': { play: c => c.tempHp(c.pickCard('quel personnage gagne 2 PV ce tour ?', MY_CHAR), 2) }, // Forteresse d'écailles
  'custom-1791480214686': { // Edwin (Héros)
    power: {
      cost: 1, label: '+1 ATK au Héros (1 volonté)',
      run: c => {
        const sabre = c.s.players[c.me].sabre;
        c.heroAtk(sabre ? 3 : 1); // Sabre : 2 ATK supplémentaires (+3 au total)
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
    quickWhen: (s, uid) => ownerSpire(s, uid) >= 3 && ownerSpire(s, uid) <= 5,
    play: c => {
      const uid = c.pickCard('sacrifie un personnage (blessures égales à son ATK).', MY_CHAR);
      if (!uid) return;
      const atk = attackOf(c.s, uid);
      sacrificePermanent(c, uid);
      c.hitChosen(atk);
    },
  },
  'custom-1791498061789': { // Pour Gwendalavir !
    play: c => {
      let amount = 2;
      if (c.at(5) && manaLeft(c) >= 1 && c.confirm(`payer 1 volonté de plus pour +${c.allies(c.me).length} blessures (1 par personnage) ?`)) { payOne(c); amount += c.allies(c.me).length; }
      c.hit(c.enemyHero, amount);
    },
  },
  'custom-1791498392068': { // Stratégie militaire
    play: c => {
      c.upOrDown();
      if (!c.allies(c.me).some(u => hasKw(c, u, 'Interception'))) return;
      const uid = c.pickCard('redresser un de tes alliés ? (il ne pourra pas attaquer ce tour)', { ...MY_CHAR, exhausted: true }, true);
      if (uid) { c.untap(uid); c.s.cards[uid].noAttackTurn = c.s.turn; }
    },
  },
  'custom-1791547559694': { play: c => { c.token('Frontalier', 4); } }, // De retour à la Citadelle
  'custom-1791661461019': { play: c => { const at2 = c.at(2); c.heroAtk(1); if (at2) { const uid = c.pickCard('quel personnage ?', ANY_CHAR); if (uid) c.hit({ kind: 'card', uid }, heroAttackOf(c.s, c.me)); } } }, // En garde
  'custom-1792611916402': { play: c => c.prevent(4) }, // Parade
  'custom-1793227692104': { play: c => { c.token('Frontalier', c.at(4) ? 2 : 1); } }, // Renforts
  'custom-1793308407060': { play: c => { if (c.at(2)) c.marker(c.pickCard('place un marqueur +1/+1 sur un allié.', ANY_CHAR)); } }, // Chevalière Exemplaire
  'custom-1793564893604': { play: c => { const at3 = c.at(3); c.destroy(c.pickCard('détruire un objet non légendaire ? (facultatif)', { heroes: 'none', kind: 'object', nonLegend: true }, true)); if (at3) c.draw(1); } }, // Éboulement
  'custom-1793637230197': { play: c => { c.prevent(6, untilMyNextTurn(c.s, c.me)); c.s.players[c.me].fortress = true; } }, // Forteresse Imprenable
  'custom-1793864092751': { play: c => { if (c.at(2)) c.tempHp(c.pickCard('quel personnage gagne 2 PV ce tour ?', MY_CHAR), 2); } }, // Jeune Écuyer

  /* ---------------- Foudre (Jaune) ---------------- */
  'MA-084': { play: c => c.upOrDown(), abilities: [{ label: 'Sacrifier : prochaine blessure +1', cost: sacrificeSelf, run: c => c.damageBonus(1) }] }, // Sphère Graphe
  'proto-ewilan-v1-hero': { power: { cost: 1, label: '1 blessure (1 volonté)', run: c => { c.hitChosen(1); } } }, // Ewilan
  'proto-ewilan-v1-salim': { // Salim : lorsqu'il attaque ou intercepte, on peut monter d'une Spire
    staticBonus: (s, uid) => (/camille|ewilan/i.test(heroDefOf(s, s.cards[uid].owner)?.name ?? '') ? { keywords: ['Interception'] } : {}),
    triggers: {
      attacked: { when: (_s, x) => self(x), run: c => { if (c.confirm('Salim attaque : monter d’une Spire ?')) c.spireBy(1); } },
      intercepted: { when: (_s, x) => self(x), run: c => { if (c.confirm('Salim intercepte : monter d’une Spire ?')) c.spireBy(1); } },
    },
  },
  'proto-ewilan-v1-etincelle': { play: c => { c.hitChosen(1); } }, // Étincelle hésitante
  'proto-ewilan-v1-foudre': { play: c => { const at3 = c.at(3); c.hit(c.enemyHero, 3); if (at3) c.spireBy(1); } }, // Foudre
  'proto-ewilan-v1-orage-camille': { play: c => c.split(c.at(4) ? 4 : 2, 2) }, // Orage Fulminant
  'proto-ewilan-v1-signature': { play: c => c.hitAll(4, { allies: true }) }, // Colère Aveugle : 4 blessures à tous les personnages
  'ewilan-arc-electrique-v1': { play: c => { const at2 = c.at(2); c.hitAll(1, { allies: true }); if (at2) c.hitAll(1, { allies: true, exhaustedOnly: true }); } }, // Arc électrique
  'custom-1791474125996': { play: c => { c.hitChosen(6); } }, // Tonnerre de Zeus
  'custom-1791733290971': { abilities: [{ label: 'Monter ou descendre d’une Spire', cost: tapSelf, run: c => c.upOrDown() }] }, // Chuchoteur
  'custom-1791736039933': { abilities: [{ label: 'Sacrifier : les deux joueurs piochent', cost: sacrificeSelf, run: c => { c.draw(1, c.me); c.draw(1, c.opp); } }] }, // Livres de l'Ordre et du Chaos
  'custom-1791745154991': { cost: (s, uid) => Math.max(1, defOf(s, uid).spire - ownerSpire(s, uid)) }, // Wyrm des Nuées
  'custom-1791997777909': { play: c => { const before = c.s.players[c.me].spireEffectTurn === c.s.turn; c.upOrDown(); if (before) c.damageBonus(1); } }, // Flux d'énergie
  'custom-1793098590843': { abilities: [{ label: 'Sacrifier : 1 blessure', cost: sacrificeSelf, run: c => { c.hitChosen(1); } }] }, // Eclair abrupt
  'custom-1793227975888': { play: c => { const t = c.pickCard('inflige 2 blessures à quel allié redressé ?', { ...ANY_CHAR, test: u => !c.s.cards[u].exhausted }); if (!t) return; const dealt = c.hit({ kind: 'card', uid: t }, 2); if (dealt > 2) c.damageBonus(1); } }, // Surcharge Orageuse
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
  'tslich-hero-verrou-v1': {}, // Ts'lich, maître du verrou : 3 compteurs Verrou à l'adversaire au début de la partie (géré par le moteur)
  'tslich-incarnation-signature-v1': { // Jamais mieux servi que par soi-même
    canPlay: (s, uid) => (faceDownLegends(s, s.cards[uid].owner) - (s.cards[uid].flipped ? 1 : 0) >= 1 ? null : 'Il faut contrôler un autre légendaire face cachée.'),
    play: c => { const def = setCardByName('Ts’lich du Verrou'); if (def) c.copyToken(def); },
  },
  'tslich-avatar-token-v1': { locksEnemySpire: true }, // Ts'lich du Verrou : l'adversaire ne bouge plus dans les Spires
  'custom-1793994311154': { canAttackUntapped: (s, uid) => ownerSpire(s, uid) >= 3 && ownerSpire(s, uid) <= 5 }, // Ts'lich (Hautes Spires : attaque un redressé et l'engage)
  'tslich-sphere-graphe-v1': { // Sphère graphe ts'lich : une seule en jeu ; la 2e jouée part à la défausse et fait piocher
    leavesWhenFull: (s, uid) => s.players[s.cards[uid].owner].board.some(u => defOf(s, u).id === 'tslich-sphere-graphe-v1'),
    play: c => {
      if (!c.uid) return;
      const other2 = c.board(c.me).some(u => u !== c.uid && named(c.s, u, 'Sphère graphe ts'));
      if (other2) {
        if (c.s.cards[c.uid]?.zone === 'board') c.move(c.uid, 'discard');
        c.log('Tu contrôles déjà une Sphère graphe ts’lich : celle-ci part à la défausse et tu pioches.');
        c.draw(1);
      }
    },
    abilities: [{ label: 'Monter ou descendre d’une Spire', cost: tapSelf, run: c => c.upOrDown() }],
  },
  'tslich-meneur-cohorte-v1': { // Meneur de cohorte
    triggers: {
      entered: {
        when: (s, x) => x.event.player === x.owner && !!x.uid && x.event.uid !== x.uid && !!x.event.uid && /raï/i.test(defOf(s, x.event.uid).subtype) && s.cards[x.event.uid].keywords.includes('Fonceur'),
        run: c => { if (c.uid && c.s.cards[c.uid]) c.tempAtk(c.uid, 1); },
      },
    },
  },
  'tslich-deplacement-cohorte-v1': { // Monolithe de cohorte Raï (légendaire)
    canPlay: (s, uid) => (faceDownLegends(s, s.cards[uid].owner) - (s.cards[uid].flipped ? 1 : 0) >= 1 ? null : 'Il faut contrôler un autre légendaire face cachée.'),
    aura: (s, _src, target) => (/raï/i.test(defOf(s, target).subtype) && isAlly(s, target) ? { atk: 1 } : {}),
  },
  'tslich-griffe-imagination-v1': { // Griffe dans l'Imagination
    play: c => {
      c.upOrDown();
      if (c.s.players[c.me].sacrificedTurn !== c.s.turn) return c.log('Tu n’as sacrifié aucun permanent ce tour-ci.');
      c.tap(c.pickCard('tu as sacrifié un permanent : engager un personnage adverse ? (facultatif)', { ...ENEMY_CHAR, test: u => !c.s.cards[u].exhausted }, true));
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
  'custom-1791588836135': { // Pertes Acceptables (le sacrifice adverse n'est pas un ciblage)
    play: c => {
      const at1 = c.at(1);
      c.draw(1);
      if (!at1) return;
      const mine = c.pickCard('sacrifie un de tes permanents.', MY_PERM);
      if (!mine) return;
      sacrificePermanent(c, mine);
      const theirs = c.board(c.opp).filter(u => isAlly(c.s, u));
      const [victim] = c.pickCards('sacrifie un de tes personnages.', theirs, 1, 1, c.opp);
      if (victim) { c.destroy(victim); c.s.players[c.opp].sacrificedTurn = c.s.turn; }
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
  'custom-1791736219148': { play: c => { const at3 = c.at(3); c.spireBy(1); if (at3) c.spireBy(-1, c.opp); } }, // Revanche
  'custom-1791999265558': { // Mercenaire du chaos
    triggers: {
      attacked: {
        when: (_s, x) => self(x),
        run: c => {
          const uid = c.pickCard('inflige 1 blessure à un allié adverse.', ENEMY_CHAR);
          if (!uid) return;
          const hurt = c.s.cards[uid].damage > 0;
          if (c.at(4) && hurt) { c.log(`${c.cardName(uid)} était déjà blessé : il est détruit.`); c.destroy(uid); } else c.hit({ kind: 'card', uid }, 1);
        },
      },
    },
  },
  'custom-1792611948348': { play: c => c.prevent(c.at(3) ? 3 : 2) }, // Blindage
  'custom-1792612322268': { // Rage ts'lich
    play: c => {
      const t = c.pickCard('inflige 2 blessures à un personnage adverse ? (facultatif)', ENEMY_CHAR, true);
      if (t) c.hit({ kind: 'card', uid: t }, 2);
      const mine = c.faceDown(c.me), theirs = c.faceDown(c.opp);
      if (mine > theirs) c.hit(c.enemyHero, mine, true);
    },
  },
  'custom-1793132775199': { // Abîmer les Spires (Réaction) : annule l'effet « ➔ Spire » de la carte adverse
    canPlay: s => (s.pending?.kind === 'respond' && s.pending.uid && !s.pending.ability && !s.pending.attack ? null : 'Seulement en réaction à une carte adverse.'),
    play: c => {
      const pend = c.s.pending;
      if (pend?.kind !== 'respond' || !pend.uid || !c.s.cards[pend.uid]) return;
      c.s.cards[pend.uid].noTiersTurn = c.s.turn;
      c.log(`Les effets « ➔ Spire » de ${c.cardName(pend.uid)} sont annulés.`);
    },
  },
  'custom-1794253543105': { // Verrou dans les Spires (légendaire)
    play: c => {
      const p = c.s.players[c.opp];
      p.verrou = (p.verrou ?? 0) + 3;
      c.log(`${p.name} gagne 3 compteurs Verrou (${p.verrou}).`);
      c.hit(c.enemyHero, p.verrou, true);
    },
  },

  /* ---------------- Nouvelles cartes (Marchombres, Dagues…) ---------------- */
  'ELL-DAG-02': { triggers: daggerSacrificedTrigger }, // Dague Marchombre
  'custom-1796683933790': { play: c => c.becomeEternal(), abilities: [daggerAbility] }, // Dague (Dessin de base : payer 1 pour la sacrifier)
  'ELL-DAG-03': { abilities: [{ label: 'Finesse 1', cost: tapSelf, run: c => finesse(c, 1) }] }, // Apprentie marchombre
  'ELL-DAG-04': { // Ceinture de Lames
    abilities: [{
      label: 'Créer un jeton Dague', cost: tapSelf,
      run: c => {
        const other2 = c.board(c.me).some(u => u !== c.uid && named(c.s, u, 'Ceinture de lames'));
        if (other2 || daggerCount(c.s, c.me) < 3) createDagger(c); else c.log('Tu contrôles déjà 3 Dagues.');
      },
    }],
  },
  'ELL-DAG-05': { play: c => { const at1 = c.at(1); c.hitChosen(2); if (at1) finesse(c, 1); } }, // Point faible
  'ELL-DAG-06': { // Chasse silencieuse
    play: c => {
      const high = c.high;
      const d = pickDagger(c, 'sacrifier une Dague (+1 blessure) ? (facultatif)', true);
      if (d) sacrificeDagger(c, d, 1, { drawOnKill: high });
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
    play: c => { if (!c.even) return; const o = c.pickCard('renvoyer une autre carte que tu contrôles en main ? (facultatif)', { ...MY_PERM, test: u => u !== c.uid }, true); if (o) c.bounce(o); },
    triggers: {
      fought: {
        when: (_s, x) => self(x),
        run: c => {
          if (!c.uid || c.s.cards[c.uid]?.zone !== 'board') return;
          c.bounce(c.uid);
          c.log('Coureur des toits revient dans ta main.');
        },
      },
    },
  },
  'MAR-MVT-02': { // Envol
    play: c => { for (const u of c.board(c.me)) if (isAlly(c.s, u)) c.untap(u); c.log('Tes Personnages peuvent attaquer une deuxième fois ce tour.'); },
  },
  'custom-1796680390508': { // Assassinat parfait
    play: c => { const uid = c.pickCard('détruire quel personnage adverse ?', ENEMY_CHAR); if (!uid) return; const hp = healthOf(c.s, uid) + c.s.cards[uid].damage; c.destroy(uid); c.hit(c.enemyHero, hp, true); },
  },
  'custom-1796681086878': { // Jamais sans mes lames : les Dagues deviennent des marqueurs sur la carte
    placesItself: true,
    ultimate: c => {
      const s = c.s;
      const p = s.players[c.me];
      const daggers = p.board.filter(u => isDagger(s, u) && s.cards[u].token);
      p.board = p.board.filter(u => !daggers.includes(u));
      for (const u of daggers) delete s.cards[u];
      const def = s.defs[c.ref.defId ?? ''];
      const holder = def ? createToken(s, c.me, { ...def, id: `${def.id}-copie` }) : null;
      if (!holder) return c.log('Terrain plein : Jamais sans mes lames n’est pas posée.');
      s.cards[holder].daggerStock = daggers.length;
      c.log(`Jamais sans mes lames arrive en jeu avec ${daggers.length} Dague${daggers.length > 1 ? 's' : ''} en marqueurs.`);
    },
  },
  'custom-1796571917269': { abilities: [{ label: 'Détruire un objet non légendaire, puis me sacrifier', cost: tapSelf, run: c => { c.destroy(c.pickCard('détruire quel objet non légendaire ?', { heroes: 'none', kind: 'object', nonLegend: true })); if (c.uid) sacrificePermanent(c, c.uid); } }] }, // Marchand Malhonnête
  'custom-1796573889805': { // Blocage précis : prévient UNE blessure
    play: c => { const odd = c.odd; c.prevent(1); if (odd && c.ref.defId) c.s.players[c.me].blocage = { turn: c.s.turn, defId: c.ref.defId }; },
    triggers: {
      prevented: {
        run: c => {
          const sp = c.s.players[c.opp].spire;
          const pick = c.option('toutes les blessures sont prévenues : faire monter ou descendre l’adversaire d’une Spire ?', ['Le faire monter', 'Le faire descendre', 'Ne rien faire'], [sp >= RULES.spireMax, sp <= RULES.spireMin, false]);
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
  'custom-1793565190212': { triggers: daggerSacrificedTrigger }, // Dague (jeton)
  'custom-1791495622770': { play: c => { c.s.players[c.me].immuneUntil = untilMyNextTurn(c.s, c.me); c.log('Jusqu’à ton prochain tour, ni toi ni tes personnages ne subissez de blessures.'); } }, // Alarme de Merwyn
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
  'custom-1796573004450': { play: c => { c.s.players[c.me].heroExhausted = false; for (const u of c.board(c.me)) if (isAlly(c.s, u)) c.s.cards[u].exhausted = false; c.log('Ton Héros et tes personnages se redressent.'); } }, // Chargez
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

  /* ---------------- Nouvelles cartes (bibliothèque du 9 décembre, 21 h 53) ---------------- */
  'custom-1796835879448': { // Prout qui s'énerve
    triggers: {
      attacked: {
        when: (_s, x) => self(x),
        run: c => {
          if (!c.uid || !c.s.cards[c.uid]) return;
          const [d] = c.pickCards(`défausser une carte pour infliger ${attackOf(c.s, c.uid)} blessures ? (facultatif)`, c.s.players[c.me].hand, 0, 1);
          if (!d) return;
          const atk = attackOf(c.s, c.uid);
          c.discard(d);
          c.hitChosen(atk);
        },
      },
    },
  },
  'custom-1796836514234': { // Maître Carboist : quand vous jouez un Dessin bleu, +1 PV
    triggers: { played: { when: (s, x) => !!x.uid && s.cards[x.uid]?.zone === 'board' && x.event.player === x.owner && !!x.event.defId && categoryOf(s.defs[x.event.defId]) === 'drawing' && s.defs[x.event.defId].color === 'Bleu', run: c => c.gain(1) } },
  },
  'custom-1796839006910': { play: c => { const at1 = c.at(1); c.draw(2); if (at1) c.untap(c.pickCard('redresser une carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true)); } }, // Classique drawspell
  'custom-1796845887910': {}, // Ewilan, the chosen one (effet géré par le moteur : Dessins Éternels gardés en jeu à la Spire 5)
  'custom-1796846979187': { play: c => { c.s.players[c.me].tripleEternal = true; c.log('L’effet de ton prochain Dessin Éternel sera triplé.'); } }, // Doppelganger
  'custom-1796847712097': { // Cadeau d'une sœur
    play: c => {
      c.heroAtk(1);
      c.s.players[c.me].heroNoRiposteTurn = c.s.turn;
      c.s.players[c.me].heroIgnoreInterceptTurn = c.s.turn;
      c.log('Ce tour, les attaques de ton Héros ne sont pas ripostées et ignorent Interception.');
      if (!daggerCount(c.s, c.me)) return;
      const d = pickDagger(c, 'sacrifier une Dague pour +1 ATK supplémentaire ? (facultatif)', true);
      if (d) { sacrificeDagger(c, d); c.heroAtk(1); }
    },
  },

  /* ---------------- Nouvelles cartes (bibliothèque du 10 décembre) ---------------- */
  'custom-1796922037296': {}, // Professeur d'Al-Jeit (sans texte)
  'custom-1796923377663': { // Fermière amicale : quand vous effectuez un effet Spire, elle se redresse (sans pouvoir attaquer à nouveau)
    triggers: {
      spireEffect: {
        when: (s, x) => x.event.player === x.owner && !!x.uid && s.cards[x.uid]?.zone === 'board' && s.cards[x.uid].exhausted,
        run: c => { if (!c.uid || !c.s.cards[c.uid]) return; c.untap(c.uid); c.s.cards[c.uid].noAttackTurn = c.s.turn; c.log('Fermière amicale ne peut plus attaquer ce tour-ci.'); },
      },
    },
  },
  'custom-1796923914039': {}, // Mr et Mme Duciel (sans texte)
  'custom-1796925689794': {}, // Sultan et Gengis (sans texte)
  'custom-1796929446769': {}, // Ewilan Gil' Sayan (texte provisoire : sans effet)
  'custom-1796922185271': { // Pince des Mers : Basses Spires, lorsqu'elle attaque, ATK et PV s'inversent jusqu'à la fin du tour (avant le combat)
    onAttackNow: (s, uid) => {
      const card = s.cards[uid];
      if (!card || s.players[card.owner].spire > 2) return;
      const atk = attackOf(s, uid);
      const hp = healthOf(s, uid) + card.damage;
      card.mods.push({ atk: hp - atk, hp: atk - hp, until: s.turn });
      log(s, card.owner, 'info', `Pince des Mers inverse son ATK et ses PV (${hp}/${atk}) jusqu’à la fin du tour.`);
    },
  },
  'custom-1796923209063': { abilities: [{ label: 'Dessins Foudre +1 ce tour (je ne me redresse pas)', cost: tapSelf, run: c => { c.s.players[c.me].foudreBonusTurn = c.s.turn; if (c.uid) c.s.cards[c.uid].skipUntap = true; c.log('Jusqu’à la fin du tour, tes Dessins Foudre infligent 1 blessure de plus.'); } }] }, // Duom Nil' Berg
  'custom-1796925233699': { play: c => { if (c.odd && c.s.players[c.me].hand.length === 0) c.draw(1); } }, // Mathieu Boulanger
  'custom-1796925962986': { // Saï Hil' Muran (Réaction)
    abilities: [{
      label: 'Redresser un autre personnage et lui donner Interception', cost: tapSelf, quick: true,
      run: c => {
        const uid = c.pickCard('quel autre personnage redresser (il gagne Interception) ?', { ...MY_CHAR, test: u => u !== c.uid });
        if (!uid) return;
        c.untap(uid);
        if (!c.s.cards[uid].keywords.includes('Interception')) c.s.cards[uid].keywords.push('Interception');
        c.log(`${c.cardName(uid)} gagne Interception.`);
      },
    }],
  },
  'custom-1796926273169': { triggers: { attacked: { when: (_s, x) => self(x), run: c => { c.token('Frontalier'); } } } }, // Edwin Til' Illan : en attaquant, un Frontalier
  'custom-1796926822466': { // Ellana Caldin
    noRiposte: true,
    dodgeWhenTargeted: true,
    abilities: [{
      label: 'Retourner en main (elle est attaquée)', quick: true,
      condition: (s, uid) => (s.pending?.kind === 'respond' && s.pending.attack?.target.kind === 'card' && s.pending.attack.target.uid === uid ? null : 'Seulement quand elle est la cible d’une attaque.'),
      run: c => {
        const pend = c.s.pending;
        if (pend?.kind === 'respond' && pend.attack) pend.cancelled = true;
        if (c.uid) c.bounce(c.uid);
        c.log('Ellana Caldin esquive : elle remonte en main et l’attaque est annulée.');
      },
    }],
    triggers: { bounced: { when: (_s, x) => self(x), run: c => finesse(c, 2) } },
  },

  /* ---------------- Nouvelles cartes (bibliothèque du 14 décembre) ---------------- */
  'custom-1796932884139': {}, // Ranger du Poll (sans texte)
  'custom-1796933983771': {}, // Les Mangemorts (Furtif)
  'custom-1796934770130': { // Pedro le Ts'lich : une fois par tour, quand vous jouez un Dessin, épuisez un personnage adverse
    triggers: {
      played: {
        when: (s, x) => !!x.uid && s.cards[x.uid]?.zone === 'board' && x.event.player === x.owner && !!x.event.defId && categoryOf(s.defs[x.event.defId]) === 'drawing' && s.players[x.owner].pedroTurn !== s.turn,
        run: c => {
          const t = c.pickCard('Pedro : épuiser quel personnage adverse ?', { ...ENEMY_CHAR, test: u => !c.s.cards[u].exhausted });
          if (!t) return;
          c.s.players[c.me].pedroTurn = c.s.turn;
          c.tap(t);
        },
      },
    },
  },
  'custom-1796937165561': {}, // Torche infinie (Flammèches et Brasiers +1 : géré par le moteur)
  'custom-1796938625280': { play: c => c.gain(10) }, // Art du rêve
  'custom-1797180915084': { play: c => { if (heroAttackOf(c.s, c.me) >= 5 && c.confirm('ton Héros a 5 ATK ou plus : monter d’une Spire ?')) c.spireBy(1); } }, // Dessinatrice à l'épée
  'custom-1796988572066': { play: c => c.tap(c.pickCard('épuise quel personnage adverse ?', { ...ENEMY_CHAR, test: u => !c.s.cards[u].exhausted })) }, // Enchainé (Éternel)
  'custom-1797014423637': { // Roi Raï (Héros)
    power: {
      cost: 0, tap: true, label: 'Éclaireur Raï ou prochain Raï −1',
      run: c => {
        const pick = c.option('Roi Raï :', ['Créer un jeton Éclaireur Raï', 'Le prochain personnage Raï joué ce tour coûte 1 de moins']);
        if (pick === 0) c.token('Éclaireur Raï');
        else { c.s.players[c.me].raiDiscountTurn = c.s.turn; c.log('Le prochain personnage Raï joué ce tour coûte 1 volonté de moins.'); }
      },
    },
  },
  'custom-1797014974406': { power: { cost: 1, label: 'Prochain soin : aussi aux personnages (1 volonté)', run: c => { c.s.players[c.me].artisTurn = c.s.turn; c.log('La prochaine fois que tu te soignes ce tour, tes personnages gagnent autant de PV jusqu’à la fin du tour.'); } } }, // Artis Valpierre (Héros)
  'custom-1797175121718': { power: { cost: 1, label: 'Furtif à un personnage (1 volonté)', run: c => { const u = c.pickCard('quel personnage devient Furtif jusqu’à la fin du tour ?', MY_CHAR); if (u) { c.s.cards[u].furtifTurn = c.s.turn; c.log(`${c.cardName(u)} est Furtif jusqu’à la fin du tour.`); } } } }, // Salim, en quête d'avenir (Héros)
  'custom-1797175413413': {}, // Héros Violet 2 (Ultime dès la Spire 5, +3 ATK si toutes ses légendaires sont face cachée : géré par le moteur)
  'custom-1797175600997': { power: { cost: 1, label: 'Attirer les attaques (1 volonté)', run: c => { c.s.players[c.me].tauntUntil = c.s.turn + 1; c.log('Jusqu’à la fin du tour adverse, les attaques adverses doivent viser ton Héros.'); } } }, // Bjorn, ami bourru (Héros)
  'custom-1797176450422': { play: c => finesse(c, c.board(c.me).some(u => isAlly(c.s, u) && (hasKeyword(c.s, u, 'Furtif') || c.s.cards[u].furtifTurn === c.s.turn)) ? 2 : 1) }, // Prendre de la hauteur
  'custom-1797178037686': { play: c => { const high = c.high; c.spireBy(1, c.me); c.spireBy(1, c.opp); if (high) c.untap(c.pickCard('redresser quelle carte de ton Imagination ?', { heroes: 'none', side: 'mine', kind: 'mana', exhausted: true }, true)); } }, // Gotta go Fast
  'custom-1797178622366': { // Tu es à moi ! : copie l'Ultime d'une légendaire face visible de l'Imagination adverse
    play: c => {
      const opts = c.s.players[c.opp].mana.filter(u => !c.s.cards[u].flipped && isLegendDef(defOf(c.s, u)) && categoryOf(defOf(c.s, u)) === 'drawing' && defOf(c.s, u).id !== 'custom-1797178622366');
      if (!opts.length) return c.log('Aucune légendaire face visible chez l’adversaire.');
      const [u] = c.pickCards('copier l’effet de quelle légendaire adverse ?', opts, 1, 1);
      if (!u) return;
      const def = defOf(c.s, u);
      c.log(`Tu es à moi ! copie ${def.name}.`);
      if (categoryOf(def) !== 'drawing') { createToken(c.s, c.me, def); return; }
      const sc = scriptOf(def);
      (sc?.ultimate ?? sc?.play)?.(c);
    },
  },

  /* ---------------- Bibliothèque du 16 décembre ---------------- */
  'custom-1797416725370': { // Héros de la Dame : s'épuise pour aller dans l'Imagination (redressé), revient épuisé à la fin du tour
    abilities: [{
      label: 'Aller dans l’Imagination (1 volonté ce tour)', cost: tapSelf,
      run: c => {
        if (!c.uid || !c.s.cards[c.uid]) return;
        const card = c.s.cards[c.uid];
        c.move(c.uid, 'mana');
        card.exhausted = false;
        card.backToRealityTurn = c.s.turn;
        c.log('Héros de la Dame rejoint ton Imagination, redressé : il revient épuisé dans la Réalité à la fin du tour.');
      },
    }],
  },
  'custom-1797417266415': { // Brûlez, traîtres ! (légendaire)
    play: c => {
      for (const p of [c.me, c.opp]) for (const u of [...c.board(p)]) { const cat = categoryOf(defOf(c.s, u)); if (cat === 'ally' || cat === 'object') c.destroy(u); }
      for (const p of [c.me, c.opp]) { for (const u of [...c.s.players[p].hand]) c.discard(u); c.draw(2, p); }
    },
  },
  'custom-1797287545113': { play: c => { if (!c.even) return; const o = c.pickCard('renvoyer quel objet sous le deck de son propriétaire ?', { heroes: 'none', kind: 'object' }); if (o) c.toDeckBottom(o); } }, // Pirate Aline
  'custom-1797427079898': { // Kraken : renvoie un personnage ciblé sous le deck de son propriétaire (Spire 5 : même redressé)
    play: c => {
      const at5 = c.at(5);
      const t = c.pickCard('renvoyer quel personnage sous le deck de son propriétaire ?', { ...ANY_CHAR, test: u => u !== c.uid && (at5 || c.s.cards[u].exhausted) });
      if (t) c.toDeckBottom(t);
    },
  },
  'custom-1797427410640': { // Revanche des faibles
    play: c => {
      const pick = c.option('choisis un effet :', ['Inverser l’ATK et les PV de tous les personnages', 'Tes personnages ont une ATK égale à leurs PV']);
      const all = pick === 0 ? [...c.board(c.me), ...c.board(c.opp)] : c.board(c.me);
      for (const u of all) {
        if (!isAlly(c.s, u)) continue;
        const card = c.s.cards[u];
        const atk = attackOf(c.s, u);
        const hp = healthOf(c.s, u) + card.damage;
        if (pick === 0) card.mods.push({ atk: hp - atk, hp: atk - hp, until: c.s.turn });
        else card.mods.push({ atk: healthOf(c.s, u) - atk, hp: 0, until: c.s.turn });
      }
      c.log(pick === 0 ? 'ATK et PV de tous les personnages inversés jusqu’à la fin du tour.' : 'Tes personnages ont une ATK égale à leurs PV jusqu’à la fin du tour.');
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
