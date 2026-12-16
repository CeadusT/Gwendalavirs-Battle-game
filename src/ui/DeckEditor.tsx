import { useMemo, useState } from 'react';
import type { CardDef, DeckList } from '../engine/types';
import { RULES, TOKEN_ONLY } from '../engine/rules';
import { SET1_CARDS, SET1_NAME } from '../data/pool';
import { loadImportedDecks } from '../data/deckStore';
import { CardView } from './CardView';
import { COLORS, isLegendCard } from './cardStyle';

interface Props {
  initial: DeckList | null;
  onSave: (deck: DeckList) => void;
  onCancel: () => void;
}

const COPY_LIMIT = 3;
const SET1_IDS = new Set(SET1_CARDS.map(c => c.id));
type Filter = 'all' | 'ally' | 'drawing' | 'item' | 'legend' | 'hero';
const FILTERS: [Filter, string][] = [['all', 'Toutes'], ['ally', 'Personnages'], ['drawing', 'Dessins'], ['item', 'Objets'], ['legend', 'Légendaires'], ['hero', 'Héros']];

const isHero = (c: CardDef) => c.type === 'Héros';
const isToken = (c: CardDef) => /jeton/i.test(c.type);
const matches = (c: CardDef, f: Filter) =>
  f === 'all' ? true
    : f === 'hero' ? isHero(c)
      : f === 'legend' ? isLegendCard(c)
        : isLegendCard(c) || isHero(c) ? false
          : f === 'drawing' ? /dessin/i.test(c.type) : f === 'item' ? /objet/i.test(c.type) : /personnage|alli/i.test(c.type);

/** Éditeur de deck avec les cartes du set livré avec le logiciel. */
export function DeckEditor({ initial, onSave, onCancel }: Props) {
  // Cartes proposées : le set livré avec le logiciel, plus toutes celles des decks importés
  // (cartes récentes du deckbuilder). Le deck modifié garde ses propres versions des cartes.
  // Les Jetons sont créés par des effets : ils ne vont pas dans un deck.
  const pool = useMemo(() => {
    const all = new Map<string, CardDef>(SET1_CARDS.map(c => [c.id, c]));
    // Les versions du set livré priment : un deck importé ne ramène pas d'anciens textes.
    for (const e of initial?.cards ?? []) if (!all.has(e.card.id)) all.set(e.card.id, e.card);
    if (initial?.hero && !all.has(initial.hero.id)) all.set(initial.hero.id, initial.hero);
    for (const deck of loadImportedDecks()) {
      for (const e of deck.cards) if (!all.has(e.card.id)) all.set(e.card.id, e.card);
      if (deck.hero && !all.has(deck.hero.id)) all.set(deck.hero.id, deck.hero);
    }
    return [...all.values()].filter(c => !isToken(c) && !TOKEN_ONLY.has(c.id));
  }, [initial]);
  const byId = useMemo(() => new Map(pool.map(c => [c.id, c])), [pool]);
  const [name, setName] = useState(initial?.name ?? 'Nouveau deck');
  const [heroId, setHeroId] = useState<string | null>(initial?.hero?.id ?? null);
  const [counts, setCounts] = useState<Map<string, number>>(() => new Map((initial?.cards ?? []).filter(e => byId.has(e.card.id)).map(e => [e.card.id, e.quantity])));
  const [filter, setFilter] = useState<Filter>('all');
  const [colors, setColors] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [zoom, setZoom] = useState<CardDef | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const legendCount = [...counts].reduce((n, [id, q]) => n + (isLegendCard(byId.get(id)!) ? q : 0), 0);
  const mainCount = [...counts].reduce((n, [id, q]) => n + (isLegendCard(byId.get(id)!) ? 0 : q), 0);
  const hero = heroId ? byId.get(heroId) ?? null : null;

  const shown = pool.filter(c => matches(c, filter) && (!colors.size || colors.has(c.color))
    && (!search.trim() || `${c.name} ${c.type} ${c.subtype}`.toLowerCase().includes(search.trim().toLowerCase())));

  const add = (c: CardDef) => {
    setMessage(null);
    if (isHero(c)) return setHeroId(c.id);
    const q = counts.get(c.id) ?? 0;
    if (isLegendCard(c) && legendCount >= RULES.manaCards) return setMessage(`${RULES.manaCards} légendaires maximum : ce sont tes cartes de volonté.`);
    if (q >= (c.unique || isLegendCard(c) ? 1 : COPY_LIMIT)) return setMessage(`${c.name} : ${c.unique || isLegendCard(c) ? '1 exemplaire' : `${COPY_LIMIT} exemplaires`} maximum.`);
    setCounts(new Map(counts).set(c.id, q + 1));
  };
  const remove = (c: CardDef) => {
    if (isHero(c)) return setHeroId(id => (id === c.id ? null : id));
    const q = counts.get(c.id) ?? 0;
    const next = new Map(counts);
    if (q <= 1) next.delete(c.id); else next.set(c.id, q - 1);
    setCounts(next);
  };

  const save = () => {
    const deck: DeckList = { name: name.trim() || 'Nouveau deck', hero, cards: [...counts].map(([id, quantity]) => ({ card: byId.get(id)!, quantity })) };
    onSave(deck);
  };

  const rows = [...counts].map(([id, q]) => ({ card: byId.get(id)!, q }))
    .sort((a, b) => Number(isLegendCard(b.card)) - Number(isLegendCard(a.card)) || a.card.spire - b.card.spire || a.card.name.localeCompare(b.card.name));

  return (
    <div className="editor">
      <section className="editor-pool">
        <header className="editor-tools">
          <h2>{pool.some(c => !SET1_IDS.has(c.id)) ? `${SET1_NAME} + cartes importées` : SET1_NAME}</h2>
          <input className="editor-search" placeholder="Rechercher…" value={search} onChange={e => setSearch(e.target.value)} />
          <div className="editor-chips">
            {FILTERS.map(([f, label]) => <button key={f} className={`chip${filter === f ? ' is-on' : ''}`} onClick={() => setFilter(f)}>{label}</button>)}
          </div>
          <div className="editor-chips">
            {Object.entries(COLORS).map(([key, c]) => (
              <button key={key} className={`chip chip--color${colors.has(key) ? ' is-on' : ''}`} style={{ '--c': c.hex } as React.CSSProperties}
                onClick={() => { const n = new Set(colors); if (n.has(key)) n.delete(key); else n.add(key); setColors(n); }}>{c.element}</button>
            ))}
          </div>
        </header>
        <p className="editor-help">Clic gauche : ajouter · clic droit : retirer · survol : agrandir</p>
        <div className="editor-grid">
          {shown.map(c => {
            const q = isHero(c) ? (heroId === c.id ? 1 : 0) : counts.get(c.id) ?? 0;
            return (
              <button key={c.id} className="editor-card" onClick={() => add(c)} onContextMenu={e => { e.preventDefault(); remove(c); }}
                onMouseEnter={() => setZoom(c)} onMouseLeave={() => setZoom(null)}>
                <CardView def={c} size={150} />
                {q > 0 && <span className="editor-qty">×{q}</span>}
              </button>
            );
          })}
        </div>
      </section>

      <aside className="editor-deck">
        <input className="editor-name" value={name} maxLength={40} onChange={e => setName(e.target.value)} />
        <div className="editor-block">
          <h3>Héros</h3>
          {hero ? <button className="editor-row" onClick={() => remove(hero)} onMouseEnter={() => setZoom(hero)} onMouseLeave={() => setZoom(null)}><span>{hero.name}</span><b>×1</b></button>
            : <p className="editor-empty">Clique sur un Héros (filtre « Héros »).</p>}
        </div>
        <div className="editor-block">
          <h3>Légendaires (volonté) · {legendCount} / {RULES.manaCards}</h3>
          {rows.filter(r => isLegendCard(r.card)).map(({ card }) => (
            <button key={card.id} className="editor-row" onClick={() => remove(card)} onMouseEnter={() => setZoom(card)} onMouseLeave={() => setZoom(null)}><span>{card.name}</span><b>×1</b></button>
          ))}
          {legendCount < RULES.manaCards && <p className="editor-empty">{RULES.manaCards - legendCount} emplacement{RULES.manaCards - legendCount > 1 ? 's' : ''} libre{RULES.manaCards - legendCount > 1 ? 's' : ''}.</p>}
        </div>
        <div className="editor-block editor-block--grow">
          <h3>Cartes · {mainCount}</h3>
          {rows.filter(r => !isLegendCard(r.card)).map(({ card, q }) => (
            <div key={card.id} className="editor-row" onMouseEnter={() => setZoom(card)} onMouseLeave={() => setZoom(null)}>
              <i className="editor-cost">{card.spire}</i><span>{card.name}</span>
              <button onClick={() => remove(card)}>−</button><b>{q}</b><button onClick={() => add(card)}>+</button>
            </div>
          ))}
        </div>
        {message && <p className="menu-message">{message}</p>}
        <div className="editor-actions">
          <button className="btn" onClick={onCancel}>Annuler</button>
          <button className="btn btn-primary" onClick={save} disabled={!counts.size}>Enregistrer le deck</button>
        </div>
      </aside>

      {zoom && <div className="editor-zoom"><CardView def={zoom} size={300} /></div>}
    </div>
  );
}
