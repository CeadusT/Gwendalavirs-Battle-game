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
  /** Bonus d'ATK temporaires : until = dernier tour où il s'applique. */
  mods: { atk: number; hp?: number; until: number }[];
  counters: number;       // compteurs (ex. Flammèche)
  skipUntap: boolean;     // ne se redresse pas au début du prochain tour de son propriétaire
  token: boolean;         // jeton : disparaît quand il quitte le terrain
  noAttackTurn: number;   // ne peut pas attaquer pendant ce tour
  noAbilityTurn?: number; // ne peut pas utiliser ses capacités pendant ce tour (Gommeur, Prison de lumière)
  furtifTurn?: number;     // Furtif jusqu'à la fin de ce tour (pouvoir de Salim)
  daggerStock?: number;    // Jamais sans mes lames : Dagues gardées en marqueurs sur la carte
  noTiersTurn?: number;
  backToRealityTurn?: number; // Héros de la Dame : placé dans l'Imagination, revient épuisé à la fin du tour    // Abîmer les Spires : ses effets « ➔ Spire » sont annulés ce tour
  untapAtEnd: boolean;    // se redresse à la fin du tour (ex. Maniel après un combat gagné)
  onceTurn: number;       // tour où sa capacité « une fois par tour » a servi
  /** Corruption silencieuse : si son propriétaire l'utilise pour la mana, il subit des blessures. */
  corrupted: { by: PlayerIndex; until: number } | null;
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
  heroTriggerTurn: number; // tour où le déclencheur « une fois par tour » du Héros a servi
  prevent: number;         // blessures à prévenir (Héros et permanents du joueur)
  preventUntil: number;    // dernier tour où la prévention s'applique
  fortress: boolean;       // Forteresse imprenable : renvoie les blessures non prévenues
  damageBonus: number;     // +X à la prochaine source de blessures
  damageBonusTurn: number;
  tempMana: number;        // mana gagnée jusqu'à la fin du tour
  tempManaTurn: number;
  freePlayTurn: number;    // Héritage d'Ellundril : cartes gratuites pendant ce tour
  noHealTurn: number;      // ne peut pas gagner de PV pendant ce tour
  spireLockUntil: number;  // Verrou dans les Spires : personne ne bouge jusqu'à ce tour inclus
  spireWatch: { amount: number; until: number }[]; // Prison des Spires : blessures quand l'adversaire change de Spire
  untargetableUntil: number; // Fumigènes : ses permanents ne peuvent pas être ciblés
  nextCharBuff: { turn: number; fonceur: boolean; atk: number } | null; // Pas sur le côté
  heroNoRiposteTurn: number; // Gant d'Ambarinal : les attaques du Héros ne sont pas ripostées
  sabre: boolean;          // Sabre d'Edwin : pouvoir amélioré
  chroniquesTurn: number;  // Chroniques : +2 mana la prochaine fois qu'un Dessin devient Éternel
  tiersTurn: number;       // tour du compteur d'effets « Spire X » réussis
  tiersCount: number;
  daggersTurn: number;     // Dagues : tour du compteur de Dagues sacrifiées
  daggersCount: number;    // Dagues déjà sacrifiées ce tour (1, 3, 5… blessures)
  chasseTurn: number;      // Chasse silencieuse : piocher quand une Dague détruit un Personnage adverse
  daggersNoInterceptTurn: number; // Course sur les toits : les Dagues ignorent Interception
  lockedTier: { level: number; until: number } | null; // Griffe : ses effets « ➔ Spire X » ne marchent pas à ce niveau
  blocage: { turn: number; defId: string } | null;     // Blocage précis : effet si ses 2 blessures sont prévenues
  preventDrawingBonus?: { turn: number; amount: number }; // Héritage de Merwyn : +1 prévenue si les blessures viennent d'un Dessin
  foudreBonusTurn?: number;  // Adrénaline : vos Dessins Foudre infligent +1 ce tour
  daggersAnyTurn?: number;   // Danse des Lames : vos Dagues peuvent viser les personnages redressés ce tour
  flammecheBonusTurn?: number; // Brasier : vos Flammèche infligent +1 ce tour
  noReactionTurn?: number;   // Sapience Dévorante : ce joueur ne peut pas jouer de Réaction ce tour
  immuneUntil?: number;      // Alarme de Merwyn : le Héros et ses personnages ne subissent pas de blessures
  minOneTurn?: number;       // Aide des rêveurs : le Héros et ses personnages ne descendent pas sous 1 PV ce tour
  spireEffectTurn?: number;  // a changé de Spire par un effet de carte ce tour (Flux d'énergie)
  drewByEffectTurn?: number; // a pioché par un effet de carte ce tour (Onde Apaisante)
  attackedTurn?: number;     // a attaqué ce tour (Ascension incandescente)
  bouncedToHandTurn?: number; // a récupéré une carte en main ce tour (Rien ne m'arrête)
  engaged?: { turn: number; uids: string[] }; // personnages adverses engagés par ses effets ce tour (Griffe)
  tempeteDefId?: string;     // Tempête Furieuse jouée : renvois en main en chaîne
  tripleEternal?: boolean;   // Doppelganger : le prochain Dessin Éternel a son effet triplé
  heroIgnoreInterceptTurn?: number; // Dague Ellana : les attaques du Héros ignorent Interception
  heroAttached?: string[];
  deckName?: string;         // nom du deck joué (affiché sous le Héros)
  playmat?: string | null;   // tapis de jeu choisi (illustration de sa moitié du plateau)
  verrou?: number;
  minOneKey?: string;        // Aide des rêveurs : la cible des blessures prévenues (« h0 », « h1 » ou uid) ne descend pas sous 1 PV           // compteurs Verrou (Ts'lich) : une montée de Spire en retire un à la place
  sacrificedTurn?: number;   // a sacrifié un permanent ce tour (Griffe dans l'Imagination)
  raiDiscountTurn?: number;  // Roi Raï : le prochain Raï joué ce tour coûte 1 de moins
  artisTurn?: number;        // Artis Valpierre : le prochain soin de ce tour profite aussi aux personnages
  tauntUntil?: number;       // Bjorn : les attaques adverses doivent viser le Héros jusqu'à ce tour
  pedroTurn?: number;        // Pedro le Ts'lich : déjà déclenché ce tour   // cartes attachées au Héros (Sabre d'Edwin), affichées sous lui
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
  /** Profondeur : 0 = action du joueur, 1 = son effet, 2 = un déclencheur qui en découle. */
  depth?: number;
  /** Cartes ou Héros concernés (uid ou « h0 » / « h1 ») : surbrillance au survol du journal. */
  refs?: string[];
  /** Blessures réduites ou bloquées (animation de bouclier). */
  blocked?: { target: string; from: number; to: number; why: string };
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

/** Fenêtre de réponse : le défenseur peut jouer des cartes rapides avant une attaque ou un Dessin adverse. */
export interface PendingRespond {
  kind: 'respond';
  defender: PlayerIndex;
  /** Attaque en attente (sinon : carte adverse jouée, uid). */
  attack?: { attacker: Attacker; target: Target };
  uid?: string;
  /** La réponse vise une capacité (uid = la carte qui l'utilise). */
  ability?: boolean;
  /** Figé : l'attaque est annulée. */
  cancelled?: boolean;
}

/** Carte jouée (historique et mise en avant). */
export interface PlayedEntry { n: number; player: PlayerIndex; defId: string; turn: number; how: 'card' | 'ultimate' | 'power' | 'ability' | 'sacrifice'; detail?: string }

/** Effet à résoudre (carte jouée, capacité, déclencheur, pouvoir, Ultime). */
export interface EffectRef {
  kind: 'play' | 'ability' | 'trigger' | 'power' | 'ultimate' | 'combat';
  player: PlayerIndex;
  /** Carte source (uid) et sa définition (gardée même si la carte a quitté le jeu). */
  uid: string | null;
  defId: string | null;
  /** Spire du joueur au moment où l'effet a été lancé. */
  spire: number;
  ability?: number;
  event?: string;
  data?: Record<string, unknown>;
  /** Effet d'une carte jouée en réponse : il se résout pendant la fenêtre de réponse. */
  response?: boolean;
}

/** Question posée à un joueur pendant la résolution d'un effet. */
export interface Ask {
  player: PlayerIndex;
  prompt: string;
  kind: 'target' | 'option' | 'cards' | 'confirm' | 'distribute';
  /** distribute : blessures à répartir entre les cibles (au plus maxTargets cibles différentes). */
  amount?: number;
  maxTargets?: number;
  targets?: Target[];
  options?: { label: string; disabled?: boolean }[];
  cards?: string[];
  min?: number;
  max?: number;
  optional?: boolean;
}
/** Répartition : clé de cible (« h0 », « h1 » ou uid) → nombre de blessures. */
export interface Allocation { alloc: Record<string, number> }
export type Answer = Target | number | string[] | boolean | Allocation | null;

export interface Resolving {
  ref: EffectRef;
  /** État juste avant l'effet : l'effet est rejoué depuis cet état avec les réponses déjà données. */
  base: GameState;
  answers: Answer[];
  ask: Ask;
}

export interface GameState {
  turn: number;             // 1, 2, 3… (chaque joueur joue un tour)
  active: PlayerIndex;
  firstPlayer: PlayerIndex;
  phase: 'mulligan' | 'playing' | 'over';
  /** Joueur qui fait son mulligan (phase 'mulligan'). */
  mulliganPlayer: PlayerIndex;
  pending: PendingIntercept | PendingRespond | null;
  /** Cartes jouées, les plus récentes à la fin. */
  played?: PlayedEntry[];
  /** Effets en attente (déclencheurs) et effet en cours de résolution (question posée). */
  queue: EffectRef[];
  /** Compteur des jetons créés (uids t1, t2…). */
  tokenSeq?: number;
  resolving: Resolving | null;
  winner: PlayerIndex | null;
  players: [PlayerState, PlayerState];
  cards: Record<string, CardInstance>;
  defs: Record<string, CardDef>;
  rng: number;              // état du générateur aléatoire (parties rejouables)
  log: LogEntry[];
  /** Profondeur courante du journal (pendant la résolution d'un effet). */
  logDepth?: number;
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
  /** Fin de la fenêtre de réponse : le défenseur ne joue (plus) rien. */
  | { type: 'PASS' }
  /** Engager une carte ou le Héros pour utiliser son effet (l'effet s'applique à la main). */
  | { type: 'TAP'; target: Target; mode: 'use' | 'engage' | 'disengage' }
  /** Réponse à la question posée par l'effet en cours. */
  | { type: 'CHOOSE'; answer: Answer }
  /** Capacité d'une carte en jeu (index dans la liste de ses capacités). */
  | { type: 'ABILITY'; uid: string; index: number }
  /** Pouvoir du Héros : une fois par tour. */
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
