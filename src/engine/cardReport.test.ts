/* Rapport de vérification des cartes (outil, pas un test) :
   joue chaque carte du set dans une situation type, à chaque Spire qui compte pour elle,
   en répondant automatiquement aux questions, et note ce que le moteur a fait.
   Lancement : CARD_REPORT=chemin/rapport.json npx vitest run src/engine/cardReport.test.ts */
// @ts-ignore : module Node, disponible sous vitest
import { writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { abilitiesOf, applyAction, createGame, defOf, heroPowerOf } from './game';
import { categoryOf, createToken } from './core';
import { isLegendDef, plainText } from './keywords';
import { SET1_CARDS } from '../data/pool';
import type { Action, Answer, Ask, CardDef, DeckList, GameState, Target } from './types';

declare const process: { env: Record<string, string | undefined> };
const OUT = process.env.CARD_REPORT;
const byName = (name: string) => SET1_CARDS.find(c => c.name === name)!;
const filler = byName('Frontalier');
const DAGUE = SET1_CARDS.find(c => c.id === 'custom-1793565190212');
const artDuReve = SET1_CARDS.find(c => c.id === 'custom-1796938625280')!;
const neutralHero: CardDef = { ...filler, id: 'report-hero', name: 'Héros neutre', type: 'Héros', subtype: '', text: '', attack: 0, health: 30, showAttack: false, showHealth: true };

interface Step { q: string; a: string; who: string }
interface Run { spire: number; how: string; steps: Step[]; log: string[]; error?: string; state: string }

/* Spires à essayer : une par condition du texte, plus une Spire « neutre » où aucune ne s'applique. */
function spiresFor(def: CardDef): number[] {
  const t = plainText(def.text);
  const conds: ((n: number) => boolean)[] = [];
  const picks = new Set<number>();
  for (const m of t.matchAll(/Spires?\s+(\d)/gi)) { const n = Number(m[1]); conds.push(x => x === n); picks.add(n); }
  if (/Spires?\s+paires?/i.test(t)) { conds.push(x => x % 2 === 0); picks.add(2); }
  if (/Spires?\s+impaires?/i.test(t)) { conds.push(x => x % 2 === 1); picks.add(3); }
  if (/Basses?\s+Spires?/i.test(t)) { conds.push(x => x <= 2); picks.add(1); }
  if (/Hautes?\s+Spires?/i.test(t)) { conds.push(x => x >= 3 && x <= 5); picks.add(4); }
  const neutral = [3, 1, 5, 0, 2, 4].find(n => !conds.some(f => f(n)));
  if (neutral !== undefined) picks.add(neutral);
  return [...picks].filter(n => n >= 0 && n <= 6).sort((a, b) => a - b);
}

function setup(def: CardDef, spire: number) {
  const isHero = def.type === 'Héros';
  const deck = (hero: CardDef, cards: CardDef[]): DeckList => ({ name: 'R', hero, cards: [{ card: { ...filler, type: 'Personnage' }, quantity: 20 }, ...cards.map(card => ({ card, quantity: 2 }))] });
  let s = createGame({ decks: [deck(isHero ? def : neutralHero, isHero ? [artDuReve] : def.id === artDuReve.id ? [def] : [def, artDuReve]), deck(neutralHero, [artDuReve])], names: ['Toi', 'Adversaire'], seed: 5, firstPlayer: 0 });
  s = applyAction(s, { type: 'MULLIGAN', player: 0, uids: [] }).state;
  s = applyAction(s, { type: 'MULLIGAN', player: 1, uids: [] }).state;
  s = structuredClone(s);
  s.turn = 3;
  s.players[0].turnsPlayed = 2; s.players[1].turnsPlayed = 2;
  for (const p of s.players) { p.tempMana = 20; p.tempManaTurn = s.turn; }
  s.players[0].spire = spire;
  s.players[1].spire = 2;
  // Situation type : 2 personnages adverses (un engagé, un redressé), un allié, une Dague si la carte en parle.
  const mk = (owner: 0 | 1, name: string, atk: number, hp: number, exhausted: boolean) => {
    const uid = createToken(s, owner, { ...filler, id: `report-${name}`, name, attack: atk, health: hp, text: '', subtype: '' })!;
    s.cards[uid].exhausted = exhausted;
    s.cards[uid].enteredOnTurn = 0;
    return uid;
  };
  mk(1, 'Ennemi engagé', 2, 3, true);
  mk(1, 'Ennemi redressé', 3, 2, false);
  mk(0, 'Ton allié', 2, 2, false);
  if (DAGUE && /dague|finesse/i.test(plainText(def.text))) { const d = createToken(s, 0, DAGUE)!; s.cards[d].enteredOnTurn = 0; }
  // Cartes qui demandent « un autre légendaire face cachée » : on retourne notre autre légendaire.
  if (/face cach/i.test(plainText(def.text))) {
    const other = s.players[0].mana.find(u => defOf(s, u).id !== def.id && isLegendDef(defOf(s, u)));
    if (other) s.cards[other].flipped = true;
  }
  s.log = [];
  return s;
}

const tName = (s: GameState, t: Target) => (t.kind === 'hero' ? `Héros ${s.players[t.player].name}` : defOf(s, t.uid).name);

/* Réponse automatique : on vise de préférence l'adversaire, on accepte, on prend la 1re option possible. */
function autoAnswer(s: GameState, ask: Ask): [Answer, string] {
  const me = ask.player;
  switch (ask.kind) {
    case 'confirm': return [true, 'Oui'];
    case 'option': {
      const i = (ask.options ?? []).findIndex(o => !o.disabled);
      return [i < 0 ? 0 : i, ask.options?.[i]?.label ?? '?'];
    }
    case 'cards': {
      const n = Math.max(ask.min ?? 0, Math.min(1, ask.max ?? 1));
      const cards = (ask.cards ?? []).slice(0, n);
      return [cards, cards.length ? cards.map(u => defOf(s, u).name).join(', ') : 'aucune'];
    }
    case 'distribute': {
      const t = (ask.targets ?? []).find(x => (x.kind === 'hero' ? x.player : s.cards[x.uid].owner) !== me) ?? ask.targets![0];
      const key = t.kind === 'hero' ? `h${t.player}` : t.uid;
      return [{ alloc: { [key]: ask.amount ?? 0 } }, `${ask.amount} sur ${tName(s, t)}`];
    }
    default: {
      const ts = ask.targets ?? [];
      const enemyCard = ts.find(t => t.kind === 'card' && s.cards[t.uid].owner !== me);
      const enemyHero = ts.find(t => t.kind === 'hero' && t.player !== me);
      const t = enemyCard ?? enemyHero ?? ts[0];
      return [t, tName(s, t)];
    }
  }
}

function resolveAll(s: GameState, steps: Step[]): GameState {
  for (let n = 0; n < 40; n++) {
    if (s.resolving) {
      const ask = s.resolving.ask;
      const [ans, label] = autoAnswer(s, ask);
      steps.push({ q: ask.prompt, a: label, who: ask.player === 0 ? 'toi' : 'adversaire' });
      const r = applyAction(s, { type: 'CHOOSE', answer: ans });
      if (r.error) { steps.push({ q: 'Réponse refusée', a: r.error, who: '' }); return s; }
      s = r.state;
    } else if (s.pending?.kind === 'respond') {
      s = applyAction(s, { type: 'PASS' }).state;
    } else return s;
  }
  return s;
}

function summary(s: GameState): string {
  const side = (p: 0 | 1) => s.players[p].board.map(u => `${defOf(s, u).name}${s.cards[u].exhausted ? ' (engagé)' : ''}${s.cards[u].damage ? ` −${s.cards[u].damage}` : ''}`).join(', ') || 'rien';
  const p0 = s.players[0], p1 = s.players[1];
  return `Toi : ${p0.heroHealth} PV · Spire ${p0.spire} · main ${p0.hand.length} · terrain : ${side(0)}\nAdversaire : ${p1.heroHealth} PV · Spire ${p1.spire} · terrain : ${side(1)}`;
}

function runOnce(def: CardDef, spire: number): Run[] {
  const runs: Run[] = [];
  const isHero = def.type === 'Héros';
  const legend = !isHero && isLegendDef(def);
  const start = setup(def, legend ? Math.max(spire, 5) : spire);
  const go = (how: string, s: GameState, action: Action | null, after?: (s: GameState) => GameState) => {
    const steps: Step[] = [];
    let error: string | undefined;
    try {
      if (action) {
        const r = applyAction(s, action);
        if (r.error) error = r.error; else s = resolveAll(r.state, steps);
      }
      if (!error && after) s = after(s);
    } catch (e) { error = `Plantage : ${(e as Error).message}`; }
    runs.push({ spire: s.players[0].spire, how, steps, log: s.log.map(l => l.text), error, state: summary(s) });
    return s;
  };
  if (isHero) {
    if (heroPowerOf(start, 0)) go('Pouvoir du Héros', start, { type: 'HERO_POWER', player: 0 });
    return runs;
  }
  if (legend) {
    const s = structuredClone(start);
    s.players[0].spire = 6;
    const uid = s.players[0].mana.find(u => defOf(s, u).id === def.id);
    if (uid) go('Joué en Ultime (Spire 6)', s, { type: 'ULTIMATE', uid });
    return runs;
  }
  const s = structuredClone(start);
  const uid = s.players[0].deck.find(u => defOf(s, u).id === def.id)!;
  const moved = applyAction(s, { type: 'MOVE', uid, to: 'hand' }).state;
  moved.log = [];
  const after = go(`Jouée depuis la main (Spire ${spire})`, moved, { type: 'PLAY_CARD', uid });
  // Capacités d'une carte restée en jeu (on fait comme si elle était là depuis un tour).
  if (after.cards[uid]?.zone === 'board' && categoryOf(def) !== 'drawing' || after.cards[uid]?.eternal) {
    const s2 = structuredClone(after);
    s2.cards[uid].enteredOnTurn = 0;
    s2.cards[uid].exhausted = false;
    for (const a of abilitiesOf(s2, uid)) {
      if (a.reason) { runs.push({ spire, how: `Capacité « ${a.label} »`, steps: [], log: [], error: `Indisponible ici : ${a.reason}`, state: '' }); continue; }
      const s3 = structuredClone(s2);
      s3.log = [];
      go(`Capacité « ${a.label} »`, s3, { type: 'ABILITY', uid, index: a.index });
    }
    // Attaque (déclencheurs « Lorsque j'attaque »).
    if (/attaque/i.test(plainText(def.text)) && categoryOf(def) === 'ally' && def.attack > 0) {
      const s4 = structuredClone(s2);
      s4.log = [];
      go('Attaque le Héros adverse', s4, { type: 'ATTACK', attacker: uid, target: { kind: 'hero', player: 1 } });
    }
  }
  return runs;
}

describe.skipIf(!OUT)('rapport des cartes', () => {
  it('génère le rapport', () => {
    const report = SET1_CARDS.map(def => {
      const spires = def.type === 'Héros' || isLegendDef(def) ? [6] : spiresFor(def);
      const runs = spires.flatMap(sp => runOnce(def, sp));
      return { id: def.id, name: def.name, type: def.type, subtype: def.subtype, color: def.color, spire: def.spire, attack: def.attack, health: def.health, showAttack: def.showAttack, showHealth: def.showHealth, text: plainText(def.text), runs };
    });
    writeFileSync(OUT!, JSON.stringify(report));
  }, 300_000);
});
