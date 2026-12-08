/* Jetons créés par les effets : repris du set livré avec le logiciel (par nom). */

import { normalizeCard } from './cards';
import type { CardDef } from './types';
import set1 from '../data/set1.json';

const norm = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").toLowerCase().trim();
const byName = new Map<string, CardDef>();
for (const raw of set1.cards) {
  const def = normalizeCard(raw as never);
  // Les jetons d'abord ; un nom en double garde le premier jeton trouvé.
  const key = norm(def.name);
  if (!byName.has(key) || /jeton/i.test(def.type)) byName.set(key, def);
}

/** Jeton par son nom (Soldat 1/1 générique s'il n'existe pas dans le set). */
export function tokenDef(name: string): CardDef {
  return byName.get(norm(name)) ?? normalizeCard({ id: `token-${norm(name)}`, name, type: 'Jeton', subtype: 'Soldat', color: 'Marron', attack: 1, health: 1, showAttack: true, showHealth: true, showSpire: false, set: "D'un monde à l'autre", text: '' } as never);
}

const byId = new Map<string, CardDef>(set1.cards.map(raw => { const d = normalizeCard(raw as never); return [d.id, d]; }));
/** Carte du set par son id (la Dague Objet des Marchombres). */
export const setCardById = (id: string) => byId.get(id);

/** Carte du set par son nom (pour « Invoquez un Ts'lich du Verrou »). */
export const setCardByName = (name: string) => byName.get(norm(name));
