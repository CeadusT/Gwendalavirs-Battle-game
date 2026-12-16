/* Cartes livrées avec le logiciel : le set « D'un monde à l'autre » (sans illustrations). */

import { normalizeCard } from '../engine/cards';
import { TOKEN_ONLY, MAX_LEGENDS } from '../engine/rules';
import { isLegendDef } from '../engine/keywords';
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
  // Les jetons (Ts'lich du Verrou) ne vont jamais dans un deck.
  return { ...deck, hero: deck.hero ? freshCard(deck.hero) : null, cards: deck.cards.filter(e => !TOKEN_ONLY.has(e.card.id)).map(e => ({ ...e, card: freshCard(e.card) })) };
}

/** Un deck n'a pas plus de 3 légendaires (elles forment l'Imagination) : message d'erreur, ou null. */
export function deckProblem(deck: DeckList): string | null {
  const legends = deck.cards.reduce((n, e) => n + (isLegendDef(e.card) ? e.quantity : 0), 0);
  return legends > MAX_LEGENDS ? `« ${deck.name} » contient ${legends} légendaires : ${MAX_LEGENDS} au maximum. Modifie le deck avant de jouer.` : null;
}
