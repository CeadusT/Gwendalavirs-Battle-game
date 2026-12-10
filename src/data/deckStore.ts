/* Decks importés, conservés entre deux lancements du logiciel. */

import type { DeckList } from '../engine/types';
import { normalizeCard } from '../engine/cards';

const KEY = 'gwb-game.importedDecks';

export function loadImportedDecks(): DeckList[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as DeckList[];
    return raw.map(d => ({
      name: String(d.name),
      hero: d.hero ? normalizeCard(d.hero as never) : null,
      cards: d.cards.map(e => ({ card: normalizeCard(e.card as never), quantity: e.quantity })),
    }));
  } catch {
    return [];
  }
}

export function saveImportedDecks(decks: DeckList[]): string | null {
  try {
    localStorage.setItem(KEY, JSON.stringify(decks));
    return null;
  } catch {
    return 'Le deck est chargé pour cette session, mais trop volumineux pour être conservé (illustrations trop lourdes ?).';
  }
}

/* Choix du menu (noms des joueurs et decks choisis), gardé entre les parties et les lancements. */
const CHOICE_KEY = 'gwb-game.menuChoice';

export interface MenuChoice { names: [string, string]; decks: [string, string] }

export function loadMenuChoice(): MenuChoice | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? 'null') as MenuChoice | null;
    return raw && Array.isArray(raw.names) && Array.isArray(raw.decks) ? raw : null;
  } catch {
    return null;
  }
}

export function saveMenuChoice(choice: MenuChoice) {
  try { localStorage.setItem(CHOICE_KEY, JSON.stringify(choice)); } catch { /* rien */ }
}
