/* ==========================================================================
   Règles du jeu — RÉGLAGES.
   Toutes les valeurs « de game design » sont ici : change-les pour tester
   d'autres équilibrages, le moteur s'adapte sans autre modification.
   ========================================================================== */

export const RULES = {
  /** Main de départ : [premier joueur, second joueur]. */
  startingHand: [3, 3],
  /** Cartes piochées au début de son PREMIER tour : [premier joueur, second joueur]. */
  firstTurnDraw: [0, 2],
  /** Spire de départ : [premier joueur, second joueur]. */
  startingSpire: [0, 0],
  /** Cartes qu'on peut changer au mulligan. */
  mulliganMax: 3,
  /** Cartes piochées au début de chaque tour (à partir de son deuxième tour). */
  drawPerTurn: 2,
  /** Cartes maximum en main à la fin de son tour. */
  handLimit: 6,
  /** Deck vide : la défausse est mélangée pour former un nouveau deck. */
  reshuffleDiscardWhenEmpty: true,

  /** Emplacements du terrain (Personnages, Objets et Dessins éternels). */
  boardSlots: 6,
  /** Cartes de mana : les légendaires du deck. */
  manaCards: 3,
  /** Un Personnage ne peut ni attaquer ni utiliser son effet le tour où il arrive. */
  summoningSickness: true,

  /** Échelle de spire : elle monte de 1 au début de chaque tour (sauf le premier). */
  spireMin: 0,
  spireMax: 6,
  /** Spire où l'on peut jouer une légendaire en Ultime. */
  ultimateSpire: 6,
  /** Spire après un Ultime (null : la spire ne bouge pas). */
  spireAfterUltimate: 0 as number | null,

  /** Points de vie du Héros s'il n'en a pas sur sa carte (ou pas de Héros). */
  defaultHeroHealth: 20,
} as const;

/* Grandes catégories de cartes (le Héros est à part).
   - 'ally'    : Personnage — va sur le terrain et combat
   - 'object'  : Objet — va sur le terrain, ne combat pas
   - 'drawing' : Dessin — effet puis défausse, sauf s'il devient Éternel
   Une carte dont le Sous-type contient « Equipement Héroïque » est une arme (Objet). */
export type Category = 'ally' | 'object' | 'drawing';

export function typeCategory(type: string): Category {
  if (/dessin/i.test(type)) return 'drawing';
  if (/objet/i.test(type)) return 'object';
  if (/personnage|alli|jeton/i.test(type)) return 'ally';
  return 'drawing';
}

export const HERO_TYPE = 'Héros';

/** Cartes qui ne sont que des jetons (créées par d'autres cartes) : jamais dans un deck. */
export const TOKEN_ONLY = new Set(['tslich-avatar-token-v1']);
/** Légendaires maximum dans un deck (elles forment l'Imagination). */
export const MAX_LEGENDS = 3;
