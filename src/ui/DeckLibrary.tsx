import { useRef, useState } from 'react';
import type { DeckList } from '../engine/types';
import { deckSize, parseDeckFile } from '../engine/cards';
import { DEMO_DECKS } from '../data/demoDecks';
import { loadImportedDecks, saveImportedDecks } from '../data/deckStore';
import { refreshDeck } from '../data/pool';
import { CardView } from './CardView';

interface Props {
  /** Ouvre l'éditeur (null : nouveau deck). */
  onEdit: (deck: DeckList | null) => void;
  onBack: () => void;
}

/** Écran Deckbuilder : tous les decks, pour les créer, les modifier, les importer ou les supprimer. */
export function DeckLibrary({ onEdit, onBack }: Props) {
  const [decks, setDecks] = useState<DeckList[]>(loadImportedDecks);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const remove = (name: string) => {
    const next = decks.filter(d => d.name !== name);
    setDecks(next);
    saveImportedDecks(next);
    setConfirm(null);
    setMessage(`Deck « ${name} » supprimé.`);
  };

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const next = [...decks];
    const taken = new Set([...DEMO_DECKS, ...next].map(d => d.name.trim().toLowerCase()));
    let added = 0;
    for (const f of Array.from(files)) {
      try {
        const deck = parseDeckFile(JSON.parse(await f.text()));
        let name = deck.name.trim() || 'Deck importé';
        for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${deck.name.trim() || 'Deck importé'} (${n})`;
        taken.add(name.toLowerCase());
        next.push({ ...deck, name });
        added++;
      } catch (e) {
        setMessage(`${f.name} : ${e instanceof Error ? e.message : 'fichier illisible.'}`);
      }
    }
    if (added) {
      setDecks(next);
      setMessage(saveImportedDecks(next) ?? `${added} deck${added > 1 ? 's' : ''} importé${added > 1 ? 's' : ''}.`);
    }
    if (file.current) file.current.value = '';
  };

  const tile = (deck: DeckList, demo: boolean) => {
    const d = refreshDeck(deck);
    return (
      <article key={(demo ? 'demo:' : '') + deck.name} className="lib-deck">
        <div className="lib-hero">{d.hero ? <CardView def={d.hero} size={150} /> : <div className="menu-noHero">Pas de Héros</div>}</div>
        <div className="lib-info">
          <strong>{deck.name}</strong>
          <span>{deckSize(deck)} cartes{demo ? ' · deck de démo' : ''}</span>
          <span>{d.hero ? `Héros : ${d.hero.name}` : 'Aucun Héros'}</span>
          <div className="lib-actions">
            {!demo && <button className="btn" onClick={() => onEdit(deck)}>Modifier</button>}
            {demo && <button className="btn" onClick={() => onEdit({ ...deck, name: `${deck.name} (copie)` })}>Copier et modifier</button>}
            {!demo && (confirm === deck.name
              ? <><button className="btn btn-danger" onClick={() => remove(deck.name)}>Supprimer pour de bon</button><button className="btn" onClick={() => setConfirm(null)}>Annuler</button></>
              : <button className="lib-x" title="Supprimer ce deck" onClick={() => setConfirm(deck.name)}>✕</button>)}
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="menu lib">
      <header className="menu-title">
        <h1>Deckbuilder</h1>
        <p>Tes decks : crée, modifie, importe ou supprime.</p>
      </header>
      <div className="menu-buttons lib-top">
        <button className="btn" onClick={onBack}>← Menu</button>
        <button className="btn btn-primary" onClick={() => onEdit(null)}>Nouveau deck</button>
        <button className="btn" onClick={() => file.current?.click()}>Importer un deck (.json)</button>
        <input ref={file} type="file" accept=".json,application/json" multiple hidden onChange={e => importFiles(e.target.files)} />
      </div>
      {message && <p className="menu-message">{message}</p>}
      <h2 className="lib-h">Mes decks · {decks.length}</h2>
      <div className="lib-grid">
        {decks.length ? decks.map(d => tile(d, false)) : <p className="menu-hint">Aucun deck pour l’instant : crée-en un ou importe un export du deckbuilder.</p>}
      </div>
      <h2 className="lib-h">Decks de démo</h2>
      <div className="lib-grid">{DEMO_DECKS.map(d => tile(d, true))}</div>
    </div>
  );
}
