/* ==========================================================================
   Partie en ligne : un joueur héberge, l'autre rejoint avec un code.
   Connexion directe entre les deux ordinateurs (WebRTC via PeerJS) :
   pas de serveur de jeu à laisser allumé. L'hôte fait tourner le moteur,
   l'invité lui envoie ses actions et reçoit l'état de la partie.
   ========================================================================== */

import Peer, { type DataConnection, type PeerOptions } from 'peerjs';
import { applyAction, createGame } from '../engine/game';
import { randomSeed } from '../engine/rng';
import type { Action, CardDef, DeckList, GameState, PlayerIndex } from '../engine/types';

const PREFIX = 'gwendalavirs-battle-';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export type Message =
  | { t: 'hello'; name: string; deck: DeckList; version: number; mat?: string | null }
  | { t: 'state'; state: GameState; seat: PlayerIndex }
  | { t: 'action'; action: Action }
  | { t: 'error'; error: string }
  | { t: 'bye' }
  | { t: 'ping' };

const PROTOCOL = 1;

export type Status =
  | { kind: 'connecting' }
  | { kind: 'waiting'; code: string }
  | { kind: 'playing' }
  | { kind: 'closed'; reason: string };

export interface OnlineCallbacks {
  status: (s: Status) => void;
  state: (state: GameState, seat: PlayerIndex) => void;
  error: (message: string) => void;
}

/** Options PeerJS : serveur public par défaut ; un autre serveur peut être réglé (tests, serveur perso). */
function peerOptions(): PeerOptions {
  try {
    const custom = localStorage.getItem('gwbPeerServer');
    if (custom) return JSON.parse(custom) as PeerOptions;
  } catch { /* stockage indisponible */ }
  return {};
}

const newCode = () => Array.from({ length: 5 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Retire les illustrations embarquées (trop lourdes à envoyer) : chacun utilise les siennes. */
const stripDef = (def: CardDef): CardDef => (def.image ? { ...def, image: undefined } : def);
export const stripDeck = (deck: DeckList): DeckList => ({ ...deck, hero: deck.hero ? stripDef(deck.hero) : deck.hero, cards: deck.cards.map(c => ({ ...c, card: stripDef(c.card) })) });
function stripState(state: GameState): GameState {
  const defs: GameState['defs'] = {};
  for (const [k, d] of Object.entries(state.defs)) defs[k] = stripDef(d);
  const resolving = state.resolving ? { ...state.resolving, base: stripState(state.resolving.base) } : null;
  return { ...state, defs, resolving };
}

/** Qui a le droit de faire cette action (-1 : personne en ligne, ce sont les actions du bac à sable). */
export function actorOf(state: GameState, action: Action): PlayerIndex | -1 {
  switch (action.type) {
    case 'MULLIGAN': case 'CONCEDE': case 'HERO_POWER': return action.player;
    case 'PLAY_CARD': case 'ABILITY': case 'ULTIMATE': return state.cards[action.uid]?.owner ?? state.active;
    case 'ATTACK': case 'END_TURN': return state.active;
    case 'INTERCEPT': case 'PASS': return state.pending?.defender ?? state.active;
    case 'CHOOSE': return state.resolving?.ask.player ?? state.active;
    default: return -1;
  }
}

/** Session réseau commune à l'hôte et à l'invité. */
export class OnlineSession {
  readonly role: 'host' | 'guest';
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private cb: OnlineCallbacks;
  private me: { name: string; deck: DeckList; mat?: string | null };
  private guest: { name: string; deck: DeckList; mat?: string | null } | null = null;
  private closed = false;
  private lastSeen = 0;
  private watchdog = 0;
  private heartbeat = 0;
  /** Hôte : état de référence de la partie. */
  state: GameState | null = null;

  private constructor(role: 'host' | 'guest', me: { name: string; deck: DeckList; mat?: string | null }, cb: OnlineCallbacks) {
    this.role = role;
    this.me = me;
    this.cb = cb;
  }

  /** Héberge une partie : renvoie la session, le code arrive par status('waiting'). */
  static host(me: { name: string; deck: DeckList; mat?: string | null }, cb: OnlineCallbacks, tries = 4): OnlineSession {
    const s = new OnlineSession('host', me, cb);
    s.openHost(tries);
    return s;
  }

  static join(code: string, me: { name: string; deck: DeckList; mat?: string | null }, cb: OnlineCallbacks): OnlineSession {
    const s = new OnlineSession('guest', me, cb);
    s.openGuest(normalizeCode(code));
    return s;
  }

  /** Sans réponse du service de connexion au bout de 20 s, on prévient au lieu de tourner en boucle. */
  private startWatchdog(message: string) {
    window.clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => this.fail(message), 20000);
  }

  private openHost(tries: number) {
    this.cb.status({ kind: 'connecting' });
    this.startWatchdog('Le service de connexion ne répond pas. Vérifie ta connexion Internet (ou ton pare-feu / antivirus) et réessaie.');
    const code = newCode();
    const peer = new Peer(PREFIX + code, peerOptions());
    this.peer = peer;
    peer.on('open', () => { window.clearTimeout(this.watchdog); this.cb.status({ kind: 'waiting', code }); });
    peer.on('connection', conn => {
      if (this.conn) { conn.on('open', () => { conn.send({ t: 'error', error: 'Cette partie est déjà complète.' } satisfies Message); setTimeout(() => conn.close(), 500); }); return; }
      this.attach(conn);
    });
    peer.on('error', err => {
      // Code déjà pris : on en tire un autre.
      if ((err as { type?: string }).type === 'unavailable-id' && tries > 0) { peer.destroy(); this.openHost(tries - 1); return; }
      this.fail(describe(err));
    });
    peer.on('disconnected', () => { if (!this.closed && !this.conn) peer.reconnect(); });
  }

  private openGuest(code: string) {
    this.cb.status({ kind: 'connecting' });
    this.startWatchdog('Impossible de rejoindre la partie : pas de réponse. Vérifie le code et ta connexion, puis réessaie.');
    if (code.length < 4) return this.fail('Code invalide.');
    const peer = new Peer(peerOptions());
    this.peer = peer;
    peer.on('open', () => this.attach(peer.connect(PREFIX + code, { reliable: true })));
    peer.on('error', err => this.fail((err as { type?: string }).type === 'peer-unavailable' ? `Aucune partie avec le code ${code}. Vérifie le code avec l’hôte.` : describe(err)));
  }

  private attach(conn: DataConnection) {
    this.conn = conn;
    conn.on('open', () => {
      // Battement de cœur : sans nouvelles de l'autre pendant 15 s, la connexion est perdue.
      if (this.role === 'guest') window.clearTimeout(this.watchdog);
      this.lastSeen = Date.now();
      this.heartbeat = window.setInterval(() => {
        this.send({ t: 'ping' });
        if (Date.now() - this.lastSeen > 15000) this.fail(this.role === 'host' ? 'Connexion perdue avec ton adversaire.' : 'Connexion perdue avec l’hôte.');
      }, 3000);
      if (this.role === 'guest') this.send({ t: 'hello', name: this.me.name, deck: stripDeck(this.me.deck), version: PROTOCOL, mat: this.me.mat ?? null });
    });
    conn.on('data', data => this.receive(data as Message));
    conn.on('close', () => this.fail(this.role === 'host' ? 'Ton adversaire a quitté la partie.' : 'L’hôte a quitté la partie.'));
    conn.on('error', err => this.fail(describe(err)));
  }

  private send(m: Message) {
    if (this.conn?.open) this.conn.send(m);
  }

  private receive(m: Message) {
    if (this.closed || !m || typeof m !== 'object') return;
    this.lastSeen = Date.now();
    if (m.t === 'ping') return;
    if (this.role === 'host') {
      if (m.t === 'hello') {
        if (m.version !== PROTOCOL) { this.send({ t: 'error', error: 'Versions du jeu différentes : mettez-vous tous les deux à jour.' }); return; }
        this.guest = { name: m.name || 'Invité', deck: m.deck, mat: typeof m.mat === 'string' ? m.mat : null };
        this.newGame();
      } else if (m.t === 'action' && this.state) {
        if (actorOf(this.state, m.action) !== 1) { this.send({ t: 'error', error: 'Ce n’est pas à toi de jouer.' }); return; }
        const r = applyAction(this.state, m.action);
        if (r.error) this.send({ t: 'error', error: r.error });
        else this.update(r.state);
      } else if (m.t === 'bye') this.fail('Ton adversaire a quitté la partie.');
    } else {
      if (m.t === 'state') { this.cb.status({ kind: 'playing' }); this.cb.state(m.state, m.seat); }
      else if (m.t === 'error') { this.cb.error(m.error); if (!this.state && /complète|Versions/.test(m.error)) this.fail(m.error); }
      else if (m.t === 'bye') this.fail('L’hôte a quitté la partie.');
    }
  }

  /** Hôte : nouvelle partie (premier joueur au hasard). Sert aussi pour la revanche. */
  newGame() {
    if (this.role !== 'host' || !this.guest) return;
    const decks: [DeckList, DeckList] = [this.me.deck, this.guest.deck];
    const state = createGame({ decks, names: [this.me.name, this.guest.name], seed: randomSeed(), firstPlayer: Math.random() < 0.5 ? 0 : 1, mats: [this.me.mat ?? null, this.guest.mat ?? null] });
    this.cb.status({ kind: 'playing' });
    this.update(state);
  }

  private update(state: GameState) {
    this.state = state;
    this.cb.state(state, 0);
    this.send({ t: 'state', state: stripState(state), seat: 1 });
  }

  /** Une action du joueur local. Renvoie une erreur immédiate, ou null si elle est partie. */
  act(action: Action): string | null {
    if (this.role === 'host') {
      if (!this.state) return 'La partie n’a pas commencé.';
      if (actorOf(this.state, action) !== 0) return 'Ce n’est pas à toi de jouer.';
      const r = applyAction(this.state, action);
      if (r.error) return r.error;
      this.update(r.state);
      return null;
    }
    this.send({ t: 'action', action });
    return null;
  }

  private fail(reason: string) {
    if (this.closed) return;
    this.closed = true;
    window.clearInterval(this.heartbeat);
    window.clearTimeout(this.watchdog);
    this.cb.status({ kind: 'closed', reason });
    this.peer?.destroy();
  }

  close() {
    if (this.closed) return;
    this.send({ t: 'bye' });
    this.closed = true;
    window.clearInterval(this.heartbeat);
    setTimeout(() => this.peer?.destroy(), 300);
  }
}

function describe(err: unknown): string {
  const type = (err as { type?: string })?.type;
  if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') return 'Impossible de joindre le service de connexion. Vérifie ta connexion Internet.';
  if (type === 'browser-incompatible') return 'Ce navigateur ne permet pas le jeu en ligne.';
  return `Erreur de connexion${type ? ` (${type})` : ''}.`;
}
