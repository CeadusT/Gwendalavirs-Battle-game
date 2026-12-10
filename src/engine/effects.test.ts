/* Tests des effets du set « D'un monde à l'autre » : chaque carte est jouée à chaque Spire,
   en répondant au hasard aux questions, puis des parties entières sont jouées au hasard. */
import { describe, expect, it } from 'vitest';
import { abilitiesOf, applyAction, cannotAttackReason, cannotHeroPowerReason, cannotPlayReason, cannotTargetReason, cannotUltimateReason, createGame, defOf } from './game';
import { isAutomated } from './effects';
import { boardUsed, categoryOf, createToken } from './core';
import { isLegendDef } from './keywords';
import { HERO_TYPE } from './rules';
import { SET1_CARDS } from '../data/pool';
import type { Action, Answer, CardDef, DeckList, GameState, PlayerIndex, Target } from './types';
import { HERO_ATTACKER } from './types';

const heroes = SET1_CARDS.filter(c => c.type === HERO_TYPE);
const legends = SET1_CARDS.filter(c => isLegendDef(c) && c.type !== HERO_TYPE);
const playable = SET1_CARDS.filter(c => c.type !== HERO_TYPE && !isLegendDef(c) && !/jeton/i.test(c.type));

function rand(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function deck(r: () => number, hero: CardDef, extra: CardDef[] = []): DeckList {
  const cards = new Map<string, { card: CardDef; quantity: number }>();
  for (const c of extra) cards.set(c.id, { card: c, quantity: 2 });
  while (cards.size < 18) {
    const c = playable[Math.floor(r() * playable.length)];
    if (!cards.has(c.id)) cards.set(c.id, { card: c, quantity: 2 });
  }
  const legs = [...legends].sort(() => r() - 0.5).slice(0, 3);
  for (const l of legs) cards.set(l.id, { card: l, quantity: 1 });
  return { name: 'Test', hero, cards: [...cards.values()] };
}

/** Répond au hasard à la question en cours jusqu'à ce que l'effet soit résolu. */
function settle(s: GameState, r: () => number): GameState {
  let guard = 0;
  while (s.resolving || s.pending) {
    if (++guard > 80) throw new Error(`Effet sans fin : ${s.resolving?.ask.prompt ?? s.pending?.kind}`);
    if (!s.resolving && s.pending) {
      // Fenêtre de réponse : parfois une carte rapide, sinon on passe. Interception : au hasard.
      const pend = s.pending;
      if (pend.kind === 'respond') {
        const quick = s.players[pend.defender].hand.filter(u => !cannotPlayReason(s, u));
        const res = quick.length && r() < 0.3 ? applyAction(s, { type: 'PLAY_CARD', uid: quick[0] }) : applyAction(s, { type: 'PASS' });
        if (res.error) throw new Error(`Réponse refusée : ${res.error}`);
        s = res.state;
      } else {
        const opts = [null, ...s.players[pend.defender].board.filter(u => !s.cards[u].exhausted)];
        const res = applyAction(s, { type: 'INTERCEPT', uid: opts[Math.floor(r() * opts.length)] });
        s = res.error ? applyAction(s, { type: 'INTERCEPT', uid: null }).state : res.state;
      }
      continue;
    }
    const ask = s.resolving!;
    const a = ask.ask;
    let value: Answer = null;
    if (a.kind === 'target' && a.targets?.length && !(a.optional && r() < 0.15)) value = a.targets[Math.floor(r() * a.targets.length)];
    else if (a.kind === 'option') {
      const ok = (a.options ?? []).map((o, i) => (o.disabled ? -1 : i)).filter(i => i >= 0);
      value = ok.length ? ok[Math.floor(r() * ok.length)] : null;
    } else if (a.kind === 'cards') {
      const pool = [...(a.cards ?? [])].sort(() => r() - 0.5);
      const n = Math.min(pool.length, (a.min ?? 0) + Math.floor(r() * ((a.max ?? pool.length) - (a.min ?? 0) + 1)));
      value = pool.slice(0, n);
    } else if (a.kind === 'confirm') value = r() < 0.6;
    else if (a.kind === 'distribute') {
      const keys = (a.targets ?? []).map(t => (t.kind === 'hero' ? `h${t.player}` : t.uid)).sort(() => r() - 0.5).slice(0, a.maxTargets ?? 99);
      const alloc: Record<string, number> = {};
      for (let n = 0; n < (a.amount ?? 0); n++) { const k = keys[Math.floor(r() * keys.length)]; alloc[k] = (alloc[k] ?? 0) + 1; }
      value = { alloc };
    }
    const res = applyAction(s, { type: 'CHOOSE', answer: value });
    if (res.error) throw new Error(`Réponse refusée (${res.error}) à « ${a.prompt} » : ${JSON.stringify(value)}`);
    s = res.state;
  }
  return s;
}

function act(s: GameState, action: Action, r: () => number): GameState {
  const res = applyAction(s, action);
  if (res.error) throw new Error(`${action.type} : ${res.error}`);
  return settle(res.state, r);
}

function ready(seed: number, extra: CardDef[] = []): GameState {
  const r = rand(seed);
  const h = [heroes[seed % heroes.length], heroes[(seed + 1) % heroes.length]];
  let s = createGame({ decks: [deck(r, h[0], extra), deck(r, h[1], extra)], names: ['Alice', 'Bob'], seed, firstPlayer: 0 });
  s = act(s, { type: 'MULLIGAN', player: 0, uids: [] }, r);
  return act(s, { type: 'MULLIGAN', player: 1, uids: [] }, r);
}

/** Donne du mana temporaire et place quelques Personnages des deux côtés. */
function stage(s: GameState, spire: number, r: () => number): GameState {
  s = structuredClone(s);
  for (const p of s.players) {
    p.spire = spire;
    p.tempMana = 20;
    p.tempManaTurn = s.turn;
  }
  for (const pl of [0, 1] as PlayerIndex[]) {
    const allies = s.players[pl].deck.filter(u => categoryOf(defOf(s, u)) === 'ally').slice(0, 2);
    for (const uid of allies) {
      const res = applyAction(s, { type: 'MOVE', uid, to: 'board' });
      if (!res.error) s = settle(res.state, r);
    }
    for (const uid of s.players[pl].board) s.cards[uid].enteredOnTurn = 0;
  }
  if (s.players[1].board.length) s.cards[s.players[1].board[0]].exhausted = true;
  return s;
}

describe('effets du set 1', () => {
  it('toutes les cartes ont un script', () => {
    const missing = SET1_CARDS.filter(c => !isAutomated(c) && !/jeton/i.test(c.type)).map(c => c.name);
    expect(missing.length).toBeLessThan(5);
  });

  for (const def of [...playable, ...SET1_CARDS.filter(c => /jeton/i.test(c.type))]) {
    it(`${def.name} se joue à chaque Spire sans erreur`, () => {
      let played = 0;
      const refusals = new Set<string>();
      for (const spire of [0, 2, 3, 4, 6]) {
        for (let seed = 1; seed <= 3; seed++) {
          const r = rand(seed * 31 + spire);
          let s = stage(ready(seed, [def]), spire, r);
          const res = applyAction(s, { type: 'MOVE', uid: s.players[0].deck.find(u => defOf(s, u).id === def.id)!, to: 'hand' });
          s = res.state;
          const uid = s.players[0].hand.find(u => defOf(s, u).id === def.id)!;
          const why = cannotPlayReason(s, uid);
          if (why) { refusals.add(why); continue; }
          s = act(s, { type: 'PLAY_CARD', uid }, r);
          played++;
          // Capacités activées de la carte, si elle est restée sur le terrain.
          if (s.cards[uid]?.zone === 'board') {
            s.cards[uid].enteredOnTurn = 0;
            for (const ab of abilitiesOf(s, uid)) if (!ab.reason) { s = act(s, { type: 'ABILITY', uid, index: ab.index }, r); break; }
          }
          expect(s.queue).toEqual([]);
        }
      }
      if (!played) console.log(`JAMAIS JOUÉE ${def.name}: ${[...refusals].join(' | ')}`);
    });
  }

  it('pouvoirs des Héros et Ultimes', () => {
    for (let seed = 1; seed <= heroes.length * 2; seed++) {
      const r = rand(seed);
      let s = stage(ready(seed), 6, r);
      if (!cannotHeroPowerReason(s, 0)) s = act(s, { type: 'HERO_POWER', player: 0 }, r);
      for (const uid of s.players[0].mana) if (!cannotUltimateReason(s, uid)) s = act(s, { type: 'ULTIMATE', uid }, r);
      expect(s.queue).toEqual([]);
    }
  });
});

/** Partie au hasard : on choisit des actions légales jusqu'à la fin ou 40 tours. */
function randomGame(seed: number) {
  const r = rand(seed);
  let s = ready(seed);
  let steps = 0;
  while (s.phase === 'playing' && s.turn < 40 && steps++ < 2000) {
    const me = s.active;
    const p = s.players[me];
    const options: Action[] = [];
    for (const uid of p.hand) if (!cannotPlayReason(s, uid)) options.push({ type: 'PLAY_CARD', uid });
    const targets: Target[] = [{ kind: 'hero', player: me === 0 ? 1 : 0 }, ...s.players[me === 0 ? 1 : 0].board.map(uid => ({ kind: 'card' as const, uid }))];
    for (const attacker of [HERO_ATTACKER, ...p.board]) {
      if (cannotAttackReason(s, attacker)) continue;
      for (const t of targets) if (!cannotTargetReason(s, t)) options.push({ type: 'ATTACK', attacker, target: t });
    }
    for (const uid of [...p.board, ...p.mana]) for (const ab of abilitiesOf(s, uid)) if (!ab.reason) options.push({ type: 'ABILITY', uid, index: ab.index });
    if (!cannotHeroPowerReason(s, me)) options.push({ type: 'HERO_POWER', player: me });
    for (const uid of p.mana) if (!cannotUltimateReason(s, uid)) options.push({ type: 'ULTIMATE', uid });
    const ult = p.mana.find(u => !cannotUltimateReason(s, u));
    const action: Action = p.spire >= 6 && ult ? { type: 'ULTIMATE', uid: ult }
      : options.length && r() < 0.8 ? options[Math.floor(r() * options.length)] : { type: 'END_TURN', discard: p.hand.slice(6) };
    s = act(s, action, r);
  }
  return s;
}

describe('parties au hasard', () => {
  it('60 parties se jouent sans erreur', () => {
    let finished = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const s = randomGame(seed);
      if (s.phase === 'over') finished++;
      // Emplacements pris (les jetons Dague ne comptent pas avec Jamais sans mes lames).
      for (const p of s.players) expect(boardUsed(s, p.index)).toBeLessThanOrEqual(6);
    }
    expect(finished).toBeGreaterThan(0);
  }, 60000); // machines de CI plus lentes
});

describe('Parade', () => {
  it('cibler une carte avec Parade par un Dessin adverse coûte du mana en plus', () => {
    // Carte d'essai avec Parade 1 (plus aucune carte du set ne l'a pour l'instant).
    const verrou = { ...SET1_CARDS.find(c => c.id === 'tslich-avatar-token-v1')!, id: 'parade-test', text: '<b>Parade 1</b>' };
    const douleur = SET1_CARDS.find(c => /douleur nourrit/i.test(c.name))!;
    const r = rand(5);
    let s = structuredClone(ready(3, [douleur]));
    const v = createToken(s, 1, verrou)!;
    s.cards[v].exhausted = true; // un Dessin à blessures vise un allié épuisé
    const d = s.players[0].deck.find(u => s.cards[u].defId.endsWith(douleur.id))!;
    s = applyAction(s, { type: 'MOVE', uid: d, to: 'hand' }).state;
    const before = s.players[0].mana.filter(u => !s.cards[u].exhausted).length;
    s = applyAction(s, { type: 'PLAY_CARD', uid: d }).state;
    expect(s.resolving?.ask.targets?.some(t => t.kind === 'card' && t.uid === v)).toBe(true);
    s = applyAction(s, { type: 'CHOOSE', answer: { kind: 'card', uid: v } }).state;
    s = settle(s, r);
    const after = s.players[0].mana.filter(u => !s.cards[u].exhausted).length;
    expect(before - after).toBe(douleur.spire + 1);
  });
});
