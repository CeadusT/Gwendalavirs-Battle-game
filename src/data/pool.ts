/* Cartes livrées avec le logiciel : le set « D'un monde à l'autre » (sans illustrations). */

import { normalizeCard } from '../engine/cards';
import type { CardDef } from '../engine/types';
import set1 from './set1.json';

export const SET1_NAME = set1.set;
export const SET1_CARDS: CardDef[] = set1.cards.map(c => normalizeCard(c as never));
export const cardById = new Map(SET1_CARDS.map(c => [c.id, c]));
