/* Cartes livrées avec le logiciel : le set « D'un monde à l'autre » (sans illustrations). */

import { normalizeCard } from '../engine/cards';
import type { CardDef, DeckList } from '../engine/types';
import set1 from './set1.json';

export const SET1_NAME = set1.set;
export const SET1_CARDS: CardDef[] = set1.cards.map(c => normalizeCard(c as never));
export const cardById = new Map(SET1_CARDS.map(c => [c.id, c]));

/** Un deck importé garde une copie des cartes du jour de son export : on la remplace par la version
    à jour du set livré avec le logiciel (même id), en gardant son illustration si le set n'en a pas. */
const freshCard = (c: CardDef): CardDef => {
  const cur = cardById.get(c.id);
  return cur ? { ...cur, image: cur.image ?? c.image } : c;
};
export function refreshDeck(deck: DeckList): DeckList {
  return { ...deck, hero: deck.hero ? freshCard(deck.hero) : null, cards: deck.cards.map(e => ({ ...e, card: freshCard(e.card) })) };
}
