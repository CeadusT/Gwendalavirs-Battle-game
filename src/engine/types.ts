/* ==========================================================================
   Types du moteur de jeu.
   Le moteur ne connaît ni React ni le DOM : il prend un état et une action,
   et renvoie le nouvel état. C'est ce qui permettra plus tard le jeu en
   ligne (le serveur fera tourner le même moteur) et une IA.
   ========================================================================== */

/** Une carte telle qu'exportée par le deckbuilder (définition, sans état de partie). */
export interface CardDef {
  id: string;
  name: string;
  type: string;
  subtype: string;
  color: string;
  rarity: string;
  set: string;
  spire: number;          // coût en Volonté (mana)
  text: string;           // texte riche (HTML limité, nettoyé à l'affichage)
  attack: number;
  health: number;
  showAttack: boolean;
  showHealth: boolean;
  showSpire: boolean;
  fullArt: boolean;
  /** Un seul exemplaire à la fois sur le terrain de son propriétaire. */
  unique: boolean;
  /** Réaction (tour adverse) : valeur, ou null s'il n'y en a pas. */
  reaction: number | null;
  image?: string;
}

export type PlayerIndex = 0 | 1;
/** mana : les légendaires, qui servent de mana · aside : cartes écartées au mulligan. */
export type Zone = 'deck' | 'hand' | 'board' | 'mana' | 'discard' | 'aside';

/** Un exemplaire de carte dans une partie. */
export interface CardInstance {
  uid: string;            // identifiant unique dans la partie
  defId: string;
  owner: PlayerIndex;
  zone: Zone;
  damage: number;         // blessures subies (PV restants = PV + bonus − blessures)
  attackBonus: number;
  healthBonus: number;
  exhausted: boolean;     // engagée : redressée au début du tour de son propriétaire
  enteredOnTurn: number;  // tour d'arrivée sur le terrain
  keywords: string[];     // mots-clés actifs sur le terrain (lus au moment où elle est jouée)
  eternal: boolean;       // Dessin Éternel resté en jeu
  flipped: boolean;       // carte de mana dont l'Ultime a été joué (face cachée)
}

export interface PlayerState {
  index: PlayerIndex;
  name: string;
  heroDefId: string | null;
  heroHealth: number;
  heroMaxHealth: number;
  heroExhausted: boolean;  // Héros engagé (a attaqué ou utilisé son effet)
  heroAttackBonus: number; // ATK donnée au Héros jusqu'à la fin du tour
  shields: number;         // 1 bouclier absorbe 1 blessure faite au Héros
  heroPowerTurn: number;   // tour où le pouvoir du Héros a été utilisé (une fois par tour)
  spire: number;           // 0 à 6, monte de 1 au début de chaque tour (sauf le premier)
  turnsPlayed: number;     // nombre de tours commencés
  mulliganDone: boolean;
  deck: string[];          // uids, le dessus du deck est à la fin du tableau
  hand: string[];
  board: string[];
  mana: string[];
  discard: string[];
  aside: string[];
}

export type LogKind = 'info' | 'play' | 'attack' | 'damage' | 'destroy' | 'turn' | 'spire' | 'manual' | 'end';
export interface LogEntry {
  turn: number;
  player: PlayerIndex | null;
  kind: LogKind;
  text: string;
}

/** Attaquant : une carte du terrain, ou « hero » pour le Héros du joueur actif. */
export type Attacker = string;
export const HERO_ATTACKER = 'hero';

/** Décision en attente : le défenseur peut intercepter une attaque visant son Héros. */
export interface PendingIntercept {
  kind: 'intercept';
  attacker: Attacker;
  defender: PlayerIndex;
}

export interface GameState {
  turn: number;             // 1, 2, 3… (chaque joueur joue un tour)
  active: PlayerIndex;
  firstPlayer: PlayerIndex;
  phase: 'mulligan' | 'playing' | 'over';
  /** Joueur qui fait son mulligan (phase 'mulligan'). */
  mulliganPlayer: PlayerIndex;
  pending: PendingIntercept | null;
  winner: PlayerIndex | null;
  players: [PlayerState, PlayerState];
  cards: Record<string, CardInstance>;
  defs: Record<string, CardDef>;
  rng: number;              // état du générateur aléatoire (parties rejouables)
  log: LogEntry[];
}

/** Cible d'une attaque ou d'un ajustement manuel. */
export type Target = { kind: 'card'; uid: string } | { kind: 'hero'; player: PlayerIndex };

export type Action =
  /** Mulligan : jusqu'à 3 cartes écartées, autant de cartes repiochées, puis les écartées sont remélangées. */
  | { type: 'MULLIGAN'; player: PlayerIndex; uids: string[] }
  /** Jouer une carte de la main : son coût est payé en engageant des cartes de mana. */
  | { type: 'PLAY_CARD'; uid: string }
  | { type: 'ATTACK'; attacker: Attacker; target: Target }
  /** Réponse du défenseur à une attaque sur son Héros : uid de la carte qui intercepte, ou null. */
  | { type: 'INTERCEPT'; uid: string | null }
  /** Engager une carte ou le Héros pour utiliser son effet (l'effet s'applique à la main). */
  | { type: 'TAP'; target: Target; mode: 'use' | 'engage' | 'disengage' }
  /** Pouvoir du Héros : une fois par tour (l'effet s'applique à la main). */
  | { type: 'HERO_POWER'; player: PlayerIndex }
  /** Jouer une légendaire de la zone de mana en Ultime (Spire 6). */
  | { type: 'ULTIMATE'; uid: string }
  /** discard : cartes défaussées si la main dépasse la limite. */
  | { type: 'END_TURN'; discard?: string[] }
  // Outils « bac à sable » pour appliquer à la main les effets pas encore programmés :
  | { type: 'DRAW'; player: PlayerIndex }
  | { type: 'ADJUST'; target: Target; stat: 'damage' | 'attack' | 'health' | 'spire' | 'shields' | 'heroAttack'; delta: number }
  | { type: 'KEYWORD'; uid: string; keyword: string; on: boolean }
  | { type: 'MOVE'; uid: string; to: 'deck' | 'hand' | 'board' | 'discard' }
  | { type: 'CONCEDE'; player: PlayerIndex };

export interface ActionResult {
  state: GameState;
  error?: string;
}

/** Deck prêt à jouer : un Héros (facultatif) et la liste des exemplaires. */
export interface DeckList {
  name: string;
  hero: CardDef | null;
  cards: { card: CardDef; quantity: number }[];
}
