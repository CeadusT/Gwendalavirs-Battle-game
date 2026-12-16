/* ==========================================================================
   Effets des cartes : file d'effets, questions aux joueurs et déclencheurs.

   Un effet est une petite fonction (voir scripts.ts) qui reçoit un « contexte »
   (Ctx). Quand l'effet a besoin d'une réponse (une cible, un choix…), il la
   demande avec ctx.ask() : si la réponse n'est pas encore connue, l'effet
   s'arrête, la question est posée au joueur, puis l'effet est rejoué depuis
   le début avec les réponses déjà données. L'état reste ainsi copiable et
   l'annulation (Ctrl+Z) fonctionne toujours.
   ========================================================================== */

import type { Answer, Ask, CardDef, EffectRef, GameState, PlayerIndex, Target } from './types';
import {
  mustPlayUltimate, ULTIMATE_FIRST, attackOf, bounceCard, categoryOf, changeSpire, costOf, createToken, dealDamage, defOf, destroyCard, discardCard, drawCards, faceDownLegends,
  gainTempMana, recordPlayed, boardUsed, hasKeyword, healHero, healthOf, heroDefOf, hooks, isAlly, log, manaAvailable, moveTo, other, payMana, setSpire, untilMyNextTurn, checkDeaths, enterBoard,
  type GameEvent,
} from './core';
import { activeText, cardKeywords, isLegendDef, isQuick, plainText } from './keywords';
import { RULES } from './rules';
import { SCRIPTS_BY_ID, SCRIPTS_BY_NAME, type CardScript } from './scripts';
import { tokenDef } from './tokens';

/** Valeur de Parade d'une carte (0 si elle n'en a pas). */
export function paradeOf(state: GameState, uid: string): number {
  const m = /Parade\s*(\d+)/i.exec(plainText(defOf(state, uid).text));
  return m ? Number(m[1]) : 0;
}

export class NeedAnswer {
  constructor(public ask: Ask) {}
}

export function scriptOf(def: CardDef | null | undefined): CardScript | undefined {
  if (!def) return undefined;
  return SCRIPTS_BY_ID[def.id] ?? SCRIPTS_BY_NAME[normalizeName(def.name)];
}
export const normalizeName = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").toLowerCase().trim();

/* ---------- Cibles ---------- */

export interface TargetFilter {
  /** Héros visables : 'any' (défaut), 'enemy', 'mine' ou 'none'. */
  heroes?: 'any' | 'enemy' | 'mine' | 'none';
  /** Cartes visables : camp et genre. */
  side?: 'any' | 'enemy' | 'mine';
  kind?: 'ally' | 'permanent' | 'object' | 'mana' | 'none';
  exhausted?: boolean;
  nonLegend?: boolean;
  /** Condition supplémentaire. */
  test?: (uid: string) => boolean;
}

export class Ctx {
  readonly me: PlayerIndex;
  readonly opp: PlayerIndex;
  readonly spire: number;
  /** cur : position dans les réponses, partagée avec les effets joués en réponse (même suite de réponses). */
  constructor(public s: GameState, public ref: EffectRef, private answers: Answer[], private cur: { i: number } = { i: 0 }, readonly depth = 0) {
    this.me = ref.player;
    this.opp = other(ref.player);
    this.spire = ref.spire;
  }

  /* --- Infos --- */
  get uid() { return this.ref.uid; }
  get def(): CardDef | null { return this.ref.defId ? this.s.defs[this.ref.defId] ?? null : null; }
  get name() { return this.def?.name ?? 'Effet'; }
  get event(): GameEvent | undefined { return this.ref.data?.event as GameEvent | undefined; }
  /** Griffe dans l'Imagination : à un niveau verrouillé, les effets « ➔ Spire X » ne marchent pas. */
  get tiersOn() {
    const lock = this.s.players[this.me].lockedTier;
    // Abîmer les Spires : l'effet « ➔ Spire » de cette carte est annulé.
    if (this.ref.uid && this.s.cards[this.ref.uid]?.noTiersTurn === this.s.turn) return false;
    return !lock || lock.until < this.s.turn || lock.level !== this.spire;
  }
  get even() { return this.tier(this.spire % 2 === 0); }
  get odd() { return this.tier(this.spire % 2 === 1); }
  get low() { return this.tier(this.spire <= 2); }
  get high() { return this.tier(this.spire >= 3 && this.spire <= 5); }
  at(n: number) { return this.tier(this.spire === n); }
  /** Un palier « Spire » est vérifié : s'il s'active, c'est un « effet Spire » (Fermière amicale…), compté une fois par effet. */
  private tierDone = false;
  private tier(match: boolean) {
    const on = this.tiersOn && match;
    if (on && !this.tierDone && this.ref.kind !== 'combat') {
      this.tierDone = true;
      hooks.onEvent(this.s, { type: 'spireEffect', player: this.me, uid: this.ref.uid ?? undefined, defId: this.ref.defId ?? undefined });
    }
    return on;
  }
  /** La source est un Dessin (pour Hiatus, Inciblable et l'Interception). */
  get fromDrawing() { return !!this.def && categoryOf(this.def) === 'drawing' && this.ref.kind !== 'ability'; }
  get enemyHero(): Target { return { kind: 'hero', player: this.opp }; }
  get myHero(): Target { return { kind: 'hero', player: this.me }; }
  board(player: PlayerIndex) { return this.s.players[player].board.filter(u => this.s.cards[u]); }
  allies(player: PlayerIndex) { return this.board(player).filter(u => isAlly(this.s, u)); }
  cardName(uid: string) { return defOf(this.s, uid).name; }
  log(text: string) { log(this.s, this.me, 'play', text); }

  /* --- Questions --- */
  ask(a: Ask): Answer {
    if (this.cur.i < this.answers.length) return this.answers[this.cur.i++];
    throw new NeedAnswer(a);
  }

  targets(f: TargetFilter = {}): Target[] {
    const out: Target[] = [];
    const heroes = f.heroes ?? 'any';
    if (heroes === 'any' || heroes === 'enemy') out.push(this.enemyHero);
    if (heroes === 'any' || heroes === 'mine') out.push(this.myHero);
    const kind = f.kind ?? 'ally';
    if (kind !== 'none') {
      const side = f.side ?? 'any';
      const players: PlayerIndex[] = side === 'any' ? [this.opp, this.me] : side === 'enemy' ? [this.opp] : [this.me];
      for (const p of players) {
        const zone = kind === 'mana' ? this.s.players[p].mana : this.board(p);
        for (const uid of zone) {
          const def = defOf(this.s, uid);
          if (kind === 'ally' && !isAlly(this.s, uid)) continue;
          if (kind === 'object' && categoryOf(def) !== 'object') continue;
          if (f.exhausted !== undefined && this.s.cards[uid].exhausted !== f.exhausted) continue;
          if (f.nonLegend && isLegendDef(def)) continue;
          if (kind !== 'mana' && !this.targetable(uid)) continue;
          if (f.test && !f.test(uid)) continue;
          out.push({ kind: 'card', uid });
        }
      }
    }
    return out;
  }

  /** Hiatus, Inciblable et Fumigènes empêchent d'être ciblé ; Parade X demande X mana de plus à un Dessin adverse. */
  targetable(uid: string): boolean {
    const card = this.s.cards[uid];
    if (card.owner !== this.me && this.s.players[card.owner].untargetableUntil >= this.s.turn) return false;
    if (this.fromDrawing && (hasKeyword(this.s, uid, 'Hiatus') || hasKeyword(this.s, uid, 'Inciblable'))) return false;
    if (this.paradeCost(uid) > manaAvailable(this.s, this.me)) return false;
    return true;
  }

  /** Parade X : cibler cette carte avec un Dessin adverse coûte X mana de plus. */
  paradeCost(uid: string): number {
    if (!this.fromDrawing || this.s.cards[uid].owner === this.me) return 0;
    return paradeOf(this.s, uid);
  }

  /** Paie la Parade de la cible choisie. */
  private payParade(t: Target | null) {
    if (t?.kind !== 'card') return;
    const cost = this.paradeCost(t.uid);
    if (cost > 0) {
      payMana(this.s, this.me, cost);
      this.log(`Parade : ${cost} volonté de plus pour cibler ${defOf(this.s, t.uid).name}.`);
    }
  }

  pick(prompt: string, f: TargetFilter = {}, optional = false): Target | null {
    const targets = this.targets(f);
    if (!targets.length) return null;
    const answer = this.ask({ player: this.me, prompt: `${this.name} : ${prompt}`, kind: 'target', targets, optional });
    const t = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer as Target : null;
    this.payParade(t);
    if (t?.kind === 'card' && this.dodged(t.uid)) return null;
    return t;
  }

  pickCard(prompt: string, f: TargetFilter, optional = false, player: PlayerIndex = this.me): string | null {
    const targets = this.targets({ ...f, heroes: 'none' });
    if (!targets.length) return null;
    const answer = this.ask({ player, prompt: `${this.name} : ${prompt}`, kind: 'target', targets, optional });
    const uid = answer && typeof answer === 'object' && !Array.isArray(answer) && 'kind' in answer && answer.kind === 'card' ? answer.uid : null;
    if (player === this.me && uid) this.payParade({ kind: 'card', uid });
    if (uid && this.dodged(uid)) return null;
    return uid;
  }

  /** Ellana Caldin : ciblée par un Dessin adverse, son propriétaire peut la renvoyer en main (l'effet la rate). */
  private dodged(uid: string): boolean {
    const card = this.s.cards[uid];
    // Ellana Caldin : ciblée par n'importe quel effet adverse (Dessin, capacité, déclencheur).
    if (!card || card.zone !== 'board' || card.owner === this.me) return false;
    if (!scriptOf(defOf(this.s, uid))?.dodgeWhenTargeted) return false;
    const answer = this.ask({ player: card.owner, prompt: `${this.name} vise ${defOf(this.s, uid).name} : la renvoyer en main ?`, kind: 'confirm' });
    if (answer !== true) return false;
    const name = defOf(this.s, uid).name;
    this.bounce(uid);
    this.log(`${name} esquive et remonte en main.`);
    return true;
  }

  option(prompt: string, labels: string[], disabled: boolean[] = []): number {
    const answer = this.ask({ player: this.me, prompt: `${this.name} : ${prompt}`, kind: 'option', options: labels.map((label, i) => ({ label, disabled: disabled[i] })) });
    return typeof answer === 'number' ? answer : 0;
  }

  confirm(prompt: string, player: PlayerIndex = this.me): boolean {
    return this.ask({ player, prompt: `${this.name} : ${prompt}`, kind: 'confirm' }) === true;
  }

  pickCards(prompt: string, cards: string[], min: number, max: number, player: PlayerIndex = this.me): string[] {
    if (!cards.length || max <= 0) return [];
    const answer = this.ask({ player, prompt: `${this.name} : ${prompt}`, kind: 'cards', cards, min: Math.min(min, cards.length), max: Math.min(max, cards.length) });
    return Array.isArray(answer) ? answer.filter(u => cards.includes(u)) : [];
  }

  /* --- Blessures --- */

  /** Inflige des blessures ; un Dessin qui vise le Héros adverse peut être intercepté. */
  hit(target: Target | null, amount: number, noIntercept = false, noRespond = false): number {
    if (!target || amount <= 0) return 0;
    // Adrénaline : vos Dessins Foudre infligent 1 blessure de plus ce tour.
    if (this.fromDrawing && /foudre/i.test(this.def?.subtype ?? '') && this.s.players[this.me].foudreBonusTurn === this.s.turn) amount += 1;
    // Brasier : vos Flammèche infligent 1 blessure de plus ce tour.
    if (/^flamm[èe]che/i.test(this.def?.name ?? '') && this.s.players[this.me].flammecheBonusTurn === this.s.turn) amount += 1;
    // Torche infinie : vos Flammèches et Brasiers infligent 1 blessure de plus.
    if (/^(flamm[èe]che|brasier)/i.test(this.def?.name ?? '') && this.board(this.me).some(u => defOf(this.s, u).id.startsWith('custom-1796937165561'))) amount += 1;
    // Rapide : le joueur visé peut répondre à toute instance de blessures.
    const victim = target.kind === 'hero' ? target.player : this.s.cards[target.uid]?.owner;
    if (!noRespond && victim !== undefined) {
      this.offerResponse(victim, `${amount} blessure${amount > 1 ? 's' : ''} sur ${target.kind === 'hero' ? 'ton Héros' : this.cardName(target.uid)}`);
      if (target.kind === 'card' && this.s.cards[target.uid]?.zone !== 'board') return 0;
    }
    let t = target;
    if (t.kind === 'hero' && t.player === this.opp && this.fromDrawing && !noIntercept) {
      const interceptors = this.board(this.opp).filter(u => hasKeyword(this.s, u, 'Interception') && !this.s.cards[u].exhausted && isAlly(this.s, u));
      if (interceptors.length) {
        const labels = [...interceptors.map(u => `Intercepter avec ${this.cardName(u)}`), 'Laisser passer'];
        const answer = this.ask({ player: this.opp, prompt: `${this.name} vise ton Héros : intercepter ?`, kind: 'option', options: labels.map(label => ({ label })) });
        const choice = typeof answer === 'number' ? answer : interceptors.length;
        if (choice < interceptors.length) {
          const uid = interceptors[choice];
          this.s.cards[uid].exhausted = true;
          log(this.s, this.opp, 'attack', `${this.cardName(uid)} intercepte ${this.name} !`);
          hooks.onEvent(this.s, { type: 'intercepted', player: this.opp, uid, defId: this.s.cards[uid].defId });
          t = { kind: 'card', uid };
        }
      }
    }
    const dealt = dealDamage(this.s, t, amount, { by: this.me, source: this.uid, reason: this.name });
    checkDeaths(this.s);
    return dealt;
  }

  /** Choisit une cible puis lui inflige des blessures. */
  /** Un Dessin qui inflige des blessures ne vise que les alliés épuisés (sauf « redressé ou non » sur la carte). */
  dmgFilter(f: TargetFilter = {}): TargetFilter {
    if (!this.fromDrawing || /redress[ée]e?s?\s+ou\s+non/i.test(plainText(this.def?.text ?? ''))) return f;
    const test = f.test;
    return { ...f, test: u => (!isAlly(this.s, u) || this.s.cards[u].exhausted) && (!test || test(u)) };
  }

  hitChosen(amount: number, f: TargetFilter = {}, prompt?: string): { target: Target | null; dealt: number } {
    const target = this.pick(prompt ?? `inflige ${amount} blessure${amount > 1 ? 's' : ''} à quelle cible ?`, this.dmgFilter(f));
    return { target, dealt: this.hit(target, amount) };
  }

  /** Blessures réparties : chaque blessure à une cible, au plus maxTargets cibles différentes. */
  split(amount: number, maxTargets: number, f: TargetFilter = {}) {
    const targets = this.targets(this.dmgFilter(f));
    if (!targets.length || amount <= 0) return;
    const key = (t: Target) => (t.kind === 'hero' ? `h${t.player}` : t.uid);
    const answer = this.ask({ player: this.me, prompt: `${this.name} : répartis ${amount} blessure${amount > 1 ? 's' : ''}${maxTargets < 99 ? ` entre ${maxTargets} cibles au plus` : ''}.`, kind: 'distribute', targets, amount, maxTargets });
    const alloc = answer && typeof answer === 'object' && 'alloc' in answer ? answer.alloc : {};
    const chosen = targets.filter(t => (alloc[key(t)] ?? 0) > 0);
    // Une seule fenêtre de réponse pour toute la répartition.
    if (chosen.some(t => (t.kind === 'hero' ? t.player : this.s.cards[t.uid].owner) === this.opp)) this.offerResponse(this.opp, `${amount} blessures réparties`);
    for (const t of chosen) if (t.kind === 'hero' || this.s.cards[t.uid]?.zone === 'board') this.hit(t, alloc[key(t)], false, true);
  }

  /** Fenêtre de réponse dans un effet : le joueur visé peut jouer ses cartes rapides avant les blessures. */
  offerResponse(defender: PlayerIndex, what: string) {
    if (defender === this.me || this.depth > 0) return;
    for (let n = 0; n < 6; n++) {
      const cards = quickPlayable(this.s, defender);
      if (!cards.length) return;
      const answer = this.ask({ player: defender, prompt: `${this.name} : ${what}. Répondre avec une carte Réaction ?`, kind: 'cards', cards, min: 0, max: 1, optional: true });
      const uid = Array.isArray(answer) ? answer[0] : undefined;
      if (!uid) return;
      this.playResponse(defender, uid);
    }
  }

  /** Joue une carte rapide en réponse, tout de suite (son effet se résout avant les blessures). */
  private playResponse(player: PlayerIndex, uid: string) {
    const s = this.s;
    const def = defOf(s, uid);
    payMana(s, player, costOf(s, uid));
    log(s, player, 'play', `${s.players[player].name} répond avec ${def.name}.`);
    recordPlayed(s, player, s.cards[uid].defId, 'card', 'en réponse');
    const before = s.queue.length;
    putIntoPlay(s, uid);
    for (const ref of s.queue.splice(before)) {
      const script = scriptOf(ref.defId ? s.defs[ref.defId] : null);
      script?.play?.(new Ctx(s, ref, this.answers, this.cur, this.depth + 1));
    }
  }

  /** Blessures à tous (sans ciblage : pas d'interception). */
  hitAll(amount: number, opts: { heroes?: boolean; allies?: boolean; permanents?: boolean; exhaustedOnly?: boolean } = {}) {
    this.offerResponse(this.opp, `${amount} blessure${amount > 1 ? 's' : ''} à tout le monde`);
    // Bonus de Dessin Foudre (Duom, Adrénaline) et « prochaine fois que vous infligez des blessures »
    // (Sphère Graphe, Catalyseur…) : une seule fois pour l'effet, mais sur chaque cible touchée.
    if (this.fromDrawing && /foudre/i.test(this.def?.subtype ?? '') && this.s.players[this.me].foudreBonusTurn === this.s.turn) amount += 1;
    const me = this.s.players[this.me];
    if (me.damageBonusTurn === this.s.turn && me.damageBonus > 0) {
      amount += me.damageBonus;
      this.log(`Bonus de blessures : +${me.damageBonus} sur chaque cible.`);
      me.damageBonus = 0;
    }
    if (opts.heroes) for (const p of [this.opp, this.me]) dealDamage(this.s, { kind: 'hero', player: p }, amount, { by: this.me, source: this.uid, reason: this.name, noBonus: true });
    for (const p of [this.opp, this.me]) {
      for (const uid of this.board(p)) {
        if (!this.s.cards[uid]) continue;
        if (!isAlly(this.s, uid)) continue;
        if (!opts.allies && !opts.permanents) continue;
        if (opts.exhaustedOnly && !this.s.cards[uid].exhausted) continue;
        dealDamage(this.s, { kind: 'card', uid }, amount, { by: this.me, source: this.uid, reason: this.name, noBonus: true });
      }
    }
    checkDeaths(this.s);
  }

  /* --- Autres effets --- */
  draw(n = 1, player: PlayerIndex = this.me) { this.s.players[player].drewByEffectTurn = this.s.turn; drawCards(this.s, player, n); log(this.s, player, 'play', `${this.s.players[player].name} pioche ${n} carte${n > 1 ? 's' : ''}.`); }
  gain(n: number, player: PlayerIndex = this.me) { healHero(this.s, player, n); }
  healCard(uid: string, n: number) { const c = this.s.cards[uid]; c.damage = Math.max(0, c.damage - n); this.log(`${this.cardName(uid)} est soigné de ${n}.`); }
  prevent(n: number, until = this.s.turn, player: PlayerIndex = this.me) {
    const p = this.s.players[player];
    if (p.preventUntil < this.s.turn) p.prevent = 0;
    p.prevent += n;
    p.preventUntil = Math.max(p.preventUntil, until);
    log(this.s, player, 'play', `${this.name} : ${p.prevent} blessure${p.prevent > 1 ? 's' : ''} à prévenir.`);
  }
  /** +n PV jusqu'à la fin du tour. */
  tempHp(uid: string | null, n: number, until = this.s.turn) {
    if (!uid || !this.s.cards[uid]) return;
    this.s.cards[uid].mods.push({ atk: 0, hp: n, until });
    this.log(`${this.cardName(uid)} gagne ${n} PV jusqu’à la fin du tour.`);
  }
  tempAtk(uid: string | null, n: number, until = this.s.turn) {
    if (!uid || !this.s.cards[uid]) return;
    this.s.cards[uid].mods.push({ atk: n, until });
    this.log(`${this.cardName(uid)} : ${n > 0 ? '+' : ''}${n} ATK${until === this.s.turn ? ' jusqu’à la fin du tour' : ''}.`);
  }
  heroAtk(n: number, player: PlayerIndex = this.me) { this.s.players[player].heroAttackBonus += n; log(this.s, player, 'play', `Le Héros de ${this.s.players[player].name} gagne +${n} ATK jusqu’à la fin du tour.`); }
  marker(uid: string | null) { if (!uid) return; const c = this.s.cards[uid]; c.attackBonus += 1; c.healthBonus += 1; this.log(`${this.cardName(uid)} reçoit un marqueur +1/+1.`); }
  tap(uid: string | null, skipUntap = false) {
    if (!uid || !this.s.cards[uid]) return;
    const c = this.s.cards[uid];
    c.exhausted = true;
    if (skipUntap) c.skipUntap = true;
    this.log(`${this.cardName(uid)} est engagé${skipUntap ? ' et ne se redressera pas au prochain tour' : ''}.`);
    if (c.zone === 'mana' && c.owner !== this.me) this.targetedMana();
    // Engager un permanent adverse (Héros Ts'lich, Griffe dans l'Imagination).
    if (c.zone === 'board' && c.owner !== this.me) {
      const p = this.s.players[this.me];
      if (p.engaged?.turn !== this.s.turn) p.engaged = { turn: this.s.turn, uids: [] };
      if (!p.engaged.uids.includes(uid)) p.engaged.uids.push(uid);
      hooks.onEvent(this.s, { type: 'engagedEnemy', player: this.opp, byPlayer: this.me, uid });
    }
  }
  untap(uid: string | null) { if (uid && this.s.cards[uid]) { this.s.cards[uid].exhausted = false; this.log(`${this.cardName(uid)} se redresse.`); } }
  destroy(uid: string | null) { if (uid) destroyCard(this.s, uid, this.me); }
  bounce(uid: string | null) { if (uid) bounceCard(this.s, uid); }
  discard(uid: string | null) { if (uid) { const n = this.cardName(uid); discardCard(this.s, uid); this.log(`${n} est défaussée.`); } }
  token(name: string, count = 1): string[] {
    const def = tokenDef(name);
    const out: string[] = [];
    for (let k = 0; k < count; k++) {
      const uid = createToken(this.s, this.me, def, cardKeywords(def, this.s.players[this.me].spire));
      if (uid) out.push(uid);
    }
    return out;
  }
  copyToken(def: CardDef) { return createToken(this.s, this.me, { ...def, id: `${def.id}-copie` }, cardKeywords(def, this.s.players[this.me].spire)); }
  spireBy(delta: number, player: PlayerIndex = this.me) {
    if (player === this.opp) this.touchedSpire();
    const moved = changeSpire(this.s, player, delta, this.name);
    if (moved) this.s.players[player].spireEffectTurn = this.s.turn;
    return moved;
  }
  spireTo(value: number, player: PlayerIndex = this.me) {
    if (player === this.opp) this.touchedSpire();
    const moved = setSpire(this.s, player, value, this.name);
    if (moved) this.s.players[player].spireEffectTurn = this.s.turn;
    return moved;
  }
  /** Un effet touche à la Spire adverse (la fait bouger ou la verrouille) : Héros Ts'lich. */
  touchedSpire() { hooks.onEvent(this.s, { type: 'touchedSpire', player: this.opp, byPlayer: this.me }); }
  /** « Montez ou descendez d'une Spire » : le joueur choisit. */
  upOrDown(player: PlayerIndex = this.me) {
    const sp = this.s.players[player].spire;
    const pick = this.option(`monter ou descendre d’une Spire (Spire ${sp}) ?`, ['Monter', 'Descendre'], [sp >= RULES.spireMax, sp <= RULES.spireMin]);
    this.spireBy(pick === 0 ? 1 : -1, player);
  }
  tempMana(n: number) { gainTempMana(this.s, this.me, n); }
  damageBonus(n: number) { const p = this.s.players[this.me]; p.damageBonus = (p.damageBonusTurn === this.s.turn ? p.damageBonus : 0) + n; p.damageBonusTurn = this.s.turn; this.log(`${this.name} : la prochaine source de blessures inflige +${n}.`); }
  faceDown(player: PlayerIndex = this.me) { return faceDownLegends(this.s, player); }
  /** Remet en jeu une carte de la défausse (Nuage protecteur : « remettez-moi en jeu engagé »). */
  returnToBoard(uid: string, exhausted = false) {
    const card = this.s.cards[uid];
    if (!card || card.zone !== 'discard') return;
    if (boardUsed(this.s, card.owner) >= RULES.boardSlots) return this.log('Terrain plein : la carte ne revient pas.');
    card.damage = 0;
    enterBoard(this.s, card, cardKeywords(defOf(this.s, uid), this.s.players[card.owner].spire), false, exhausted);
    this.log(`${this.cardName(uid)} revient en jeu${exhausted ? ', engagé' : ''}.`);
  }

  /** La carte devient un Dessin Éternel (si elle est dans la défausse). */
  becomeEternal(exhausted = false) {
    const uid = this.uid;
    if (!uid || !this.s.cards[uid] || this.s.cards[uid].zone === 'board') return;
    if (boardUsed(this.s, this.me) >= RULES.boardSlots) return this.log('Terrain plein : la carte ne peut pas devenir Éternelle.');
    const card = this.s.cards[uid];
    enterBoard(this.s, card, cardKeywords(defOf(this.s, uid), this.spire), true, exhausted);
    if (!card.keywords.includes('Éternel')) card.keywords.push('Éternel');
    this.log(`${this.name} devient Éternel.`);
    onBecameEternal(this.s, this.me);
  }
  /** Signale qu'une carte de l'Imagination (zone de mana) adverse est ciblée (Héros Ts'lich). */
  targetedMana() { hooks.onEvent(this.s, { type: 'targetedMana', player: this.opp, byPlayer: this.me }); }
  move(uid: string, zone: 'hand' | 'deck' | 'discard' | 'mana') { moveTo(this.s, this.s.cards[uid], zone); }
  /** Renvoie une carte sous le deck de son propriétaire (un jeton disparaît). */
  toDeckBottom(uid: string) {
    const card = this.s.cards[uid];
    if (!card) return;
    const name = this.cardName(uid);
    moveTo(this.s, card, 'deck');
    const deck = this.s.players[card.owner].deck;
    if (this.s.cards[uid] && deck[deck.length - 1] === uid) { deck.pop(); deck.unshift(uid); }
    this.log(`${name} est renvoyé sous le deck de son propriétaire.`);
  }
  /** Joue gratuitement une carte (de la main, du deck ou de la défausse). */
  playFree(uid: string) { playCardFree(this.s, uid); }
}

/* ---------- Résolution ---------- */

/** Rejoue un effet depuis l'état donné avec les réponses connues. */
function runRef(state: GameState, ref: EffectRef, answers: Answer[]): { state: GameState; ask?: Ask } {
  const work = structuredClone(state);
  const def = ref.defId ? work.defs[ref.defId] : null;
  const script = scriptOf(def);
  const ctx = new Ctx(work, ref, answers);
  // Journal : les lignes d'un effet sont indentées sous l'action, celles d'un déclencheur un cran plus loin.
  if (ref.kind === 'trigger' && def) {
    work.logDepth = 1;
    log(work, ref.player, 'play', `↳ ${def.name} se déclenche`, ref.uid ? { refs: [ref.uid] } : {});
    work.logDepth = 2;
  } else work.logDepth = ref.kind === 'combat' ? 0 : 1;
  try {
    if (ref.kind === 'play' || ref.kind === 'ultimate') (ref.kind === 'ultimate' ? script?.ultimate ?? script?.play : script?.play)?.(ctx);
    else if (ref.kind === 'power') script?.power?.run(ctx);
    else if (ref.kind === 'ability') script?.abilities?.[ref.ability ?? 0]?.run(ctx);
    else if (ref.kind === 'trigger') script?.triggers?.[ref.event as GameEvent['type']]?.run(ctx);
    else if (ref.kind === 'combat') hooks.combat(work, ref.data ?? {});
    work.logDepth = 0;
    return { state: work };
  } catch (e) {
    // Question : on renvoie l'état tel qu'il est à ce moment (jetons créés, cartes piochées…),
    // pour l'affichage. L'effet sera rejoué depuis « base » avec les réponses.
    if (e instanceof NeedAnswer) {
      // Partie finie en cours d'effet : plus de question à poser.
      if (work.phase === 'over') return { state: work };
      return { state: work, ask: e.ask };
    }
    throw e;
  }
}

/** Résout la file d'effets jusqu'à la prochaine question (ou jusqu'à ce qu'elle soit vide). */
export function drive(state: GameState): GameState {
  let s = state;
  // Une interception en attente passe d'abord : les déclencheurs attendent la fin du combat.
  // Pendant une fenêtre de réponse, seuls les effets des cartes jouées en réponse se résolvent.
  while (s.phase !== 'over' && !s.resolving && s.queue.length && (!s.pending || (s.pending.kind === 'respond' && s.queue[0].response))) {
    const [ref, ...rest] = s.queue;
    const base: GameState = { ...s, queue: rest };
    const result = runRef(base, ref, []);
    if (result.ask) {
      s = { ...result.state, resolving: { ref, base, answers: [], ask: result.ask } };
      break;
    }
    s = result.state;
  }
  return s;
}

/** Vérifie et applique une réponse à la question en cours. */
export function answer(state: GameState, value: Answer): { state: GameState; error?: string } {
  const r = state.resolving;
  if (!r) return { state, error: 'Aucune question en cours.' };
  const a = r.ask;
  const key = (t: Target) => (t.kind === 'hero' ? `h${t.player}` : t.uid);
  if (value === null) {
    if (!a.optional && a.kind !== 'confirm') return { state, error: 'Ce choix est obligatoire.' };
  } else if (a.kind === 'target') {
    if (typeof value !== 'object' || Array.isArray(value) || !a.targets?.some(t => key(t) === key(value as Target))) return { state, error: 'Cible invalide.' };
  } else if (a.kind === 'option') {
    if (typeof value !== 'number' || !a.options?.[value] || a.options[value].disabled) return { state, error: 'Choix invalide.' };
  } else if (a.kind === 'distribute') {
    if (typeof value !== 'object' || !('alloc' in value)) return { state, error: 'Répartition invalide.' };
    const keys = new Set((a.targets ?? []).map(key));
    const entries = Object.entries(value.alloc).filter(([, n]) => n > 0);
    const total = entries.reduce((n, [, v]) => n + v, 0);
    if (entries.some(([k, n]) => !keys.has(k) || !Number.isInteger(n))) return { state, error: 'Cible invalide.' };
    if (entries.length > (a.maxTargets ?? 99)) return { state, error: `${a.maxTargets} cibles au plus.` };
    if (total !== a.amount) return { state, error: `Répartis exactement ${a.amount} blessure${(a.amount ?? 0) > 1 ? 's' : ''} (${total} pour l’instant).` };
  } else if (a.kind === 'cards') {
    if (!Array.isArray(value) || value.length < (a.min ?? 0) || value.length > (a.max ?? Infinity) || value.some(u => !a.cards?.includes(u))) return { state, error: `Choisis entre ${a.min} et ${a.max} carte(s).` };
  }
  const answers = [...r.answers, value];
  const result = runRef(r.base, r.ref, answers);
  if (result.ask) return { state: { ...result.state, resolving: { ...r, answers, ask: result.ask } } };
  return { state: drive({ ...result.state, resolving: null }) };
}

export function pushEffect(state: GameState, ref: EffectRef) {
  state.queue.push(ref);
}

/* ---------- Jouer une carte (effets de jeu) ---------- */

/** Une carte jouée : paiement déjà fait. Dessin → défausse ou Éternel ; sinon → terrain. Puis son effet. */
export function putIntoPlay(state: GameState, uid: string) {
  const card = state.cards[uid];
  const def = defOf(state, uid);
  const player = state.players[card.owner];
  const spire = player.spire;
  const keywords = cardKeywords(def, spire);
  const eternalSubtype = /[ée]ternel/i.test(def.subtype);
  if (categoryOf(def) === 'drawing') {
    // Ewilan the chosen one (Spire 5) : un Dessin Éternel va dans la Réalité (reste en jeu).
    const chosen = eternalSubtype && spire >= 5 && isChosenOne(heroDefOf(state, card.owner));
    const eternal = keywords.includes('Éternel') || chosen;
    if (eternal && boardUsed(state, card.owner) < RULES.boardSlots) {
      // Ewilan : le Dessin Éternel arrive épuisé dans la Réalité.
      enterBoard(state, card, keywords, true, chosen || /arrive (épuisée?|engagée?)/i.test(activeText(def, spire).text));
      onBecameEternal(state, card.owner);
    } else moveTo(state, card, 'discard');
  } else {
    enterBoard(state, card, keywords, false, /Arrive (engagée?|épuisée?)/i.test(plainText(def.text)));
  }
  pushEffect(state, { kind: 'play', player: card.owner, uid, defId: card.defId, spire });
  // Doppelganger : l'effet du prochain Dessin Éternel est triplé.
  if (eternalSubtype && categoryOf(def) === 'drawing' && player.tripleEternal) {
    player.tripleEternal = false;
    pushEffect(state, { kind: 'play', player: card.owner, uid, defId: card.defId, spire });
    pushEffect(state, { kind: 'play', player: card.owner, uid, defId: card.defId, spire });
    log(state, card.owner, 'play', `Doppelganger : l’effet de ${def.name} est triplé.`);
  }
}

function playCardFree(state: GameState, uid: string) {
  const card = state.cards[uid];
  if (!card) return;
  const def = defOf(state, uid);
  const p = state.players[card.owner];
  if (categoryOf(def) !== 'drawing' && boardUsed(state, card.owner) >= RULES.boardSlots) return log(state, card.owner, 'info', `Terrain plein : ${def.name} ne peut pas être joué.`);
  log(state, card.owner, 'play', `${p.name} joue gratuitement ${def.name}.`);
  putIntoPlay(state, uid);
}

/** Chroniques de Gwendalavir : +2 mana la prochaine fois qu'un Dessin devient Éternel ce tour-ci. */
function onBecameEternal(state: GameState, player: PlayerIndex) {
  const p = state.players[player];
  if (p.chroniquesTurn === state.turn) {
    p.chroniquesTurn = 0;
    gainTempMana(state, player, 2);
  }
}

/* ---------- Déclencheurs ---------- */

hooks.onEvent = (state, e) => {
  // Prison des Spires : blessures quand l'adversaire change de Spire.
  if (e.type === 'spireChanged') {
    const watcher = state.players[other(e.player)];
    for (const w of watcher.spireWatch) if (w.until >= state.turn) dealDamage(state, { kind: 'hero', player: e.player }, w.amount, { reason: 'Prison des Spires' });
  }
  const push = (uid: string | null, defId: string, owner: PlayerIndex) => {
    const def = state.defs[defId];
    const trigger = scriptOf(def)?.triggers?.[e.type];
    if (!trigger) return;
    if (trigger.when && !trigger.when(state, { uid, owner, event: e })) return;
    state.queue.push({ kind: 'trigger', player: owner, uid, defId, spire: state.players[owner].spire, event: e.type, data: { event: e } });
  };
  for (const p of state.players) {
    for (const uid of p.board) if (state.cards[uid]) push(uid, state.cards[uid].defId, p.index);
    if (p.heroDefId) push(null, p.heroDefId, p.index);
  }
  // Tempête Furieuse (jouée en Ultime) : une carte qui revient dans la main de son joueur fait renvoyer un permanent adverse.
  if (e.type === 'bounced' && state.players[e.player].tempeteDefId) {
    const defId = state.players[e.player].tempeteDefId!;
    state.queue.push({ kind: 'trigger', player: e.player, uid: null, defId, spire: state.players[e.player].spire, event: 'bounced', data: { event: e } });
  }
  // « À ma mort » / « lorsque je suis défaussé » : la carte n'est plus sur le terrain.
  if ((e.type === 'died' || e.type === 'discarded') && e.defId) push(e.uid ?? null, e.defId, e.player);
  // « Si je suis remontée en main » (Ellana Caldin) : la carte est dans la main.
  if (e.type === 'bounced' && e.uid && state.cards[e.uid]) push(e.uid, state.cards[e.uid].defId, e.player);
};

hooks.spireLock = (state, player) =>
  state.players[other(player)].board.some(uid => state.cards[uid] && !!scriptOf(defOf(state, uid))?.locksEnemySpire);

hooks.staticBonus = (state, uid) => {
  const card = state.cards[uid];
  const fn = scriptOf(state.defs[card.defId])?.staticBonus;
  const r = fn ? fn(state, uid) : {};
  let atk = r.atk ?? 0;
  // Auras des autres cartes de son camp (Monolithe de cohorte Raï…).
  for (const src of state.players[card.owner].board) {
    if (src === uid || !state.cards[src]) continue;
    const aura = scriptOf(defOf(state, src))?.aura;
    if (aura) atk += aura(state, src, uid).atk ?? 0;
  }
  return { atk, hp: r.hp ?? 0, keywords: r.keywords ?? [] };
};

hooks.daggersFree = (state, player) => state.players[player].board.some(uid => state.cards[uid] && !!scriptOf(defOf(state, uid))?.daggersFree);

hooks.cost = (state, uid) => {
  const def = state.defs[state.cards[uid].defId];
  const base = scriptOf(def)?.cost?.(state, uid) ?? def.spire;
  // Roi Raï : le prochain personnage Raï joué ce tour coûte 1 de moins.
  const p = state.players[state.cards[uid].owner];
  if (p.raiDiscountTurn === state.turn && /ra[ïi]/i.test(def.subtype) && categoryOf(def) === 'ally') return Math.max(0, base - 1);
  return base;
};

/* ---------- Infos pour l'interface ---------- */

export interface AbilityInfo { index: number; label: string; reason: string | null }

/** Capacités utilisables d'une carte en jeu (terrain ou zone de mana). */
export function abilitiesOf(state: GameState, uid: string): AbilityInfo[] {
  const card = state.cards[uid];
  const script = scriptOf(defOf(state, uid));
  const list = (script?.abilities ?? []).map((a, index) => ({ index, label: a.label, reason: abilityReason(state, uid, index) }))
    .filter(a => (script!.abilities![a.index].zone ?? 'board') === card.zone);
  if (canReplayEternal(state, uid)) list.push({ index: REPLAY_ETERNAL, label: `Engager et payer ${costOf(state, uid)} : refaire son effet`, reason: replayEternalReason(state, uid) });
  return list;
}

/** Ewilan (« the chosen one ») : reconnue par son id (son nom change dans le deckbuilder). */
export const isChosenOne = (def: CardDef | null | undefined) => !!def && (def.id === 'custom-1796845887910' || /chosen one/i.test(def.name));

/** Ewilan the chosen one : « engagez vos Dessins Éternels en payant leur coût pour activer leur effet ». */
export const REPLAY_ETERNAL = 100;
export function canReplayEternal(state: GameState, uid: string): boolean {
  const card = state.cards[uid];
  return !!card && card.zone === 'board' && card.eternal && categoryOf(defOf(state, uid)) === 'drawing' && isChosenOne(heroDefOf(state, card.owner));
}
export function replayEternalReason(state: GameState, uid: string): string | null {
  const card = state.cards[uid];
  if (state.resolving || state.pending) return 'Un effet est en cours.';
  if (card.owner !== state.active) return "Ce n'est pas ton tour.";
  if (mustPlayUltimate(state, card.owner)) return ULTIMATE_FIRST;
  if (card.exhausted) return 'Cette carte est déjà engagée.';
  if (costOf(state, uid) > manaAvailable(state, card.owner)) return `Il faut ${costOf(state, uid)} volonté.`;
  return null;
}

export function abilityReason(state: GameState, uid: string, index: number): string | null {
  const card = state.cards[uid];
  const ability = scriptOf(defOf(state, uid))?.abilities?.[index];
  if (!card || !ability) return 'Capacité introuvable.';
  if (state.phase !== 'playing') return 'La partie n’est pas en cours.';
  if (state.resolving) return 'Un effet est en cours.';
  // Fenêtre de réponse : seul le défenseur, et seulement une capacité rapide (Gommeur…).
  if (state.pending && !(state.pending.kind === 'respond' && card.owner === state.pending.defender && ability.quick)) return 'Un effet est en cours.';
  if (card.owner !== state.active && !ability.quick) return "Ce n'est pas ton tour.";
  if (mustPlayUltimate(state, card.owner)) return ULTIMATE_FIRST;
  // Sapience Dévorante : pas de Réaction ce tour, capacités rapides comprises.
  if (ability.quick && card.owner !== state.active && (state.players[card.owner].noReactionTurn ?? 0) === state.turn) return 'Sapience Dévorante : pas de Réaction possible ce tour-ci.';
  if ((card.noAbilityTurn ?? 0) === state.turn) return 'Cette carte ne peut pas utiliser ses capacités ce tour-ci.';
  if ((ability.zone ?? 'board') !== card.zone) return 'La carte doit être en jeu.';
  const cost = ability.cost ?? {};
  if (cost.tap && card.exhausted) return 'Cette carte est déjà engagée.';
  if ((cost.tap || cost.sacrifice) && card.zone === 'board' && isAlly(state, uid) && state.cards[uid].enteredOnTurn === state.turn && !hasKeyword(state, uid, 'Fonceur')) return 'Il vient d’arriver : il pourra utiliser son effet au prochain tour.';
  if (cost.counter && card.counters <= 0) return 'Plus de compteur.';
  if (cost.mana && manaAvailable(state, card.owner) < cost.mana) return `Il faut ${cost.mana} volonté.`;
  return ability.condition?.(state, uid) ?? null;
}

export const playCostOf = (state: GameState, uid: string) => costOf(state, uid);

/** Cartes rapides que le joueur peut jouer maintenant (volonté, place sur le terrain, conditions). */
/** Carte jouable en Réaction maintenant (mot-clé, ou condition de la carte : Ordre de l'empereur). */
export function quickNow(state: GameState, uid: string): boolean {
  const card = state.cards[uid];
  if ((state.players[card.owner].noReactionTurn ?? 0) === state.turn) return false; // Sapience Dévorante
  const def = defOf(state, uid);
  // Un personnage avec « Réaction » ne se joue pas depuis la main en réponse : sa Réaction marche une fois en jeu.
  return (isQuick(def) && categoryOf(def) !== 'ally') || !!scriptOf(def)?.quickWhen?.(state, uid);
}

export function quickPlayable(state: GameState, player: PlayerIndex): string[] {
  const p = state.players[player];
  return p.hand.filter(uid => {
    const def = defOf(state, uid);
    if (!quickNow(state, uid) || costOf(state, uid) > manaAvailable(state, player)) return false;
    if (categoryOf(def) !== 'drawing' && boardUsed(state, player) >= RULES.boardSlots) return false;
    return !scriptOf(def)?.canPlay?.(state, uid);
  });
}
export const extraPlayReason = (state: GameState, uid: string) => scriptOf(defOf(state, uid))?.canPlay?.(state, uid) ?? null;
export const isAutomated = (def: CardDef) => !!scriptOf(def) && !scriptOf(def)?.manual;
export const manualNote = (def: CardDef) => scriptOf(def)?.manual ?? null;
export const heroPowerOf = (state: GameState, player: PlayerIndex) => scriptOf(heroDefOf(state, player))?.power ?? null;
export const statsFor = (state: GameState, uid: string) => ({ attack: attackOf(state, uid), health: healthOf(state, uid) });
export { untilMyNextTurn };
