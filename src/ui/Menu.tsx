import { useEffect, useRef, useState } from 'react';
import type { DeckList } from '../engine/types';
import { deckSize, parseDeckFile } from '../engine/cards';
import { DEMO_DECKS } from '../data/demoDecks';
import { loadImportedDecks, loadMenuChoice, saveImportedDecks, saveMenuChoice } from '../data/deckStore';
import { CardView } from './CardView';
import { deckProblem } from '../data/pool';
import { PlaymatPicker } from './playmat';
import { importLibraryImages, imageCount, useImagesVersion } from '../data/images';

export interface MatchSetup {
  players: [{ name: string; deck: DeckList }, { name: string; deck: DeckList }];
  /** Écran de passage entre les tours (deux joueurs sur le même ordinateur). */
  hotseat: boolean;
}

/** Jeu en ligne : le joueur 1 du menu (nom + deck) héberge ou rejoint. */
export interface OnlineRequest {
  mode: 'host' | 'join';
  code?: string;
  name: string;
  deck: DeckList;
}

interface Props {
  initial: MatchSetup | null;
  onStart: (setup: MatchSetup) => void;
  onOnline: (request: OnlineRequest) => void;
  /** Ouvre l'éditeur de deck (deck = null : nouveau deck). */
  onEditDeck: (deck: DeckList | null) => void;
  /** Ouvre l'écran Deckbuilder (liste des decks). */
  onLibrary: () => void;
}

export function Menu({ initial, onStart, onOnline, onEditDeck, onLibrary }: Props) {
  useImagesVersion();
  const imagesInput = useRef<HTMLInputElement>(null);
  const [imported, setImported] = useState<DeckList[]>(loadImportedDecks);
  const decks = [...DEMO_DECKS, ...imported];
  const stored = loadMenuChoice();
  const indexOf = (name: string | undefined, fallback: number) => {
    const i = name ? decks.findIndex(d => d.name === name) : -1;
    return i >= 0 ? i : Math.min(fallback, decks.length - 1);
  };
  const [names, setNames] = useState<[string, string]>([initial?.players[0].name ?? stored?.names[0] ?? 'Joueur 1', initial?.players[1].name ?? stored?.names[1] ?? 'Joueur 2']);
  const [choice, setChoice] = useState<[number, number]>([
    indexOf(initial?.players[0].deck.name ?? stored?.decks[0], 0),
    indexOf(initial?.players[1].deck.name ?? stored?.decks[1], 1),
  ]);
  // Le choix est mémorisé : il revient après une partie, une modification de deck ou un redémarrage.
  useEffect(() => {
    if (decks[choice[0]] && decks[choice[1]]) saveMenuChoice({ names, decks: [decks[choice[0]].name, decks[choice[1]].name] });
  }, [names, choice, imported]); // eslint-disable-line react-hooks/exhaustive-deps
  const [openPicker, setOpenPicker] = useState<0 | 1 | null>(null);
  const [showMats, setShowMats] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [hotseat, setHotseat] = useState(initial?.hotseat ?? true);
  const [message, setMessage] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  // Decks lus, en attente d'un nom (un à la fois).
  const [naming, setNaming] = useState<DeckList[]>([]);
  const [newName, setNewName] = useState('');
  const takenNames = new Set([...DEMO_DECKS, ...imported].map(d => d.name.trim().toLowerCase()));
  const freeName = (base: string) => {
    let name = base.trim() || 'Deck importé';
    for (let n = 2; takenNames.has(name.toLowerCase()); n++) name = `${base.trim() || 'Deck importé'} (${n})`;
    return name;
  };

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const read: DeckList[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      try {
        read.push(parseDeckFile(JSON.parse(await file.text())));
      } catch (e) {
        errors.push(`${file.name} : ${e instanceof Error ? e.message : 'fichier illisible.'}`);
      }
    }
    setMessage(errors.length ? errors.join(' ') : null);
    if (read.length) { setNaming(read); setNewName(freeName(read[0].name)); }
    if (fileInput.current) fileInput.current.value = '';
  };

  /** Valide le nom du deck en cours d'import : jamais deux decks du même nom. */
  const confirmName = () => {
    const name = newName.trim();
    if (!name) return setMessage('Donne un nom à ce deck.');
    if (takenNames.has(name.toLowerCase())) return setMessage(`Un deck s’appelle déjà « ${name} » : choisis un autre nom.`);
    const [deck, ...rest] = naming;
    const next = [...imported, { ...deck, name }];
    setImported(next);
    const storageError = saveImportedDecks(next);
    setMessage(storageError ?? `Deck « ${name} » importé.`);
    setNaming(rest);
    if (rest.length) setNewName(freeName(rest[0].name));
  };

  const importImages = async (file: File | undefined) => {
    if (!file) return;
    try {
      const n = await importLibraryImages(file);
      setMessage(`${n} illustration${n > 1 ? 's' : ''} importée${n > 1 ? 's' : ''}.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Fichier illisible.');
    }
    if (imagesInput.current) imagesInput.current.value = '';
  };

  const removeDeck = (index: number) => {
    const name = decks[index].name;
    const next = imported.filter(d => d.name !== name);
    setImported(next);
    saveImportedDecks(next);
    setChoice(c => c.map(i => (i === index ? 0 : i > index ? i - 1 : i)) as [number, number]);
  };

  const start = () => {
    const problem = deckProblem(decks[choice[0]]) ?? deckProblem(decks[choice[1]]);
    if (problem) return setMessage(problem);
    onStart({
      players: [{ name: names[0].trim() || 'Joueur 1', deck: decks[choice[0]] }, { name: names[1].trim() || 'Joueur 2', deck: decks[choice[1]] }],
      hotseat,
    });
  };

  return (
    <div className="menu">
      <header className="menu-title">
        <h1>Gwendalavir’s Battle</h1>
        <p>Partie locale — deux joueurs sur le même ordinateur</p>
      </header>

      <div className="menu-players">
        {([0, 1] as const).map(p => {
          const deck = decks[choice[p]];
          return (
            <section className="menu-player" key={p}>
              <label className="field">
                <span>Nom du joueur {p + 1}</span>
                <input value={names[p]} maxLength={24} onChange={e => setNames(n => (p === 0 ? [e.target.value, n[1]] : [n[0], e.target.value]))} />
              </label>
              <div className="field">
                <span>Deck</span>
                <div className="deckPicker" onMouseLeave={() => { setOpenPicker(null); setConfirmDelete(null); }}>
                  <button type="button" className="deckPicker-current" onClick={() => setOpenPicker(o => (o === p ? null : p))}>
                    <span>{deck.name}</span><span className="deckPicker-arrow">▾</span>
                  </button>
                  {openPicker === p && (
                    <ul className="deckPicker-list">
                      {decks.map((d, i) => (
                        <li key={i} className={`deckPicker-item${i === choice[p] ? ' is-current' : ''}`}
                          onClick={() => { setChoice(c => (p === 0 ? [i, c[1]] : [c[0], i])); setOpenPicker(null); setConfirmDelete(null); }}>
                          <span className="deckPicker-name">{d.name}</span>
                          {i >= DEMO_DECKS.length && (confirmDelete === i ? (
                            <button type="button" className="deckPicker-confirm" title="Supprimer définitivement ce deck"
                              onClick={e => { e.stopPropagation(); removeDeck(i); setConfirmDelete(null); }}>Supprimer ?</button>
                          ) : (
                            <button type="button" className="deckPicker-delete" title="Supprimer ce deck"
                              onClick={e => { e.stopPropagation(); setConfirmDelete(i); }}>✕</button>
                          ))}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              <div className="menu-deck">
                {deck.hero ? <CardView def={deck.hero} size={150} /> : <div className="menu-noHero">Pas de Héros<br />({20} PV par défaut)</div>}
                <div className="menu-deckInfo">
                  <strong>{deck.name}</strong>
                  <span>{deckSize(deck)} cartes</span>
                  <span>{deck.hero ? `Héros : ${deck.hero.name}` : 'Aucun Héros'}</span>
                  {choice[p] >= DEMO_DECKS.length && <button className="link" onClick={() => onEditDeck(deck)}>Modifier ce deck</button>}
                  {choice[p] >= DEMO_DECKS.length && <button className="link" onClick={() => removeDeck(choice[p])}>Retirer ce deck</button>}
                </div>
              </div>
            </section>
          );
        })}
      </div>

      <div className="menu-actions">
        <label className="check">
          <input type="checkbox" checked={hotseat} onChange={e => setHotseat(e.target.checked)} />
          Cacher la main entre les tours (écran « passe l’ordinateur »)
        </label>
        <div className="menu-buttons">
          <button className="btn" onClick={onLibrary}>Deckbuilder</button>
          <button className="btn" onClick={() => setShowMats(true)}>Tapis de jeu</button>
          <button className="btn" onClick={() => onEditDeck(null)}>Créer un deck</button>
          <button className="btn" onClick={() => fileInput.current?.click()}>Importer un deck (.json)</button>
          <button className="btn" onClick={() => imagesInput.current?.click()} title="Export de bibliothèque du deckbuilder (Card Studio → Exporter JSON)">Importer les illustrations</button>
          <button className="btn btn-primary" onClick={start}>Lancer la partie</button>
        </div>
        <input ref={fileInput} type="file" accept=".json,application/json" multiple hidden onChange={e => importFiles(e.target.files)} />
        <input ref={imagesInput} type="file" accept=".json,application/json" hidden onChange={e => importImages(e.target.files?.[0])} />
        {message && <p className="menu-message">{message}</p>}
        {naming.length > 0 && (
          <div className="overlay">
            <div className="dialog">
              <h2>Nom du deck importé</h2>
              <p className="dialog-hint">{naming[0].cards.reduce((n, e) => n + e.quantity, 0)} cartes{naming[0].hero ? ` · Héros : ${naming[0].hero.name}` : ''}{naming.length > 1 ? ` · encore ${naming.length - 1} deck${naming.length > 2 ? 's' : ''} après celui-ci` : ''}</p>
              <label className="field">
                <span>Nom</span>
                <input autoFocus value={newName} maxLength={40} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && confirmName()} />
              </label>
              {takenNames.has(newName.trim().toLowerCase()) && <p className="menu-message">Ce nom est déjà pris : un autre deck serait écrasé.</p>}
              <div className="dialog-buttons">
                <button className="btn" onClick={() => { setNaming(naming.slice(1)); if (naming[1]) setNewName(freeName(naming[1].name)); }}>Ignorer ce deck</button>
                <button className="btn btn-primary" disabled={!newName.trim() || takenNames.has(newName.trim().toLowerCase())} onClick={confirmName}>Importer</button>
              </div>
            </div>
          </div>
        )}
        <section className="menu-online">
          <h2>Jouer en ligne</h2>
          <p className="menu-hint">Avec le nom et le deck du joueur 1. L’hôte reçoit un code et le donne à son adversaire, qui le tape ici.</p>
          <div className="row-online">
            <button className="btn btn-primary" onClick={() => { const pb = deckProblem(decks[choice[0]]); if (pb) return setMessage(pb); onOnline({ mode: 'host', name: names[0].trim() || 'Joueur 1', deck: decks[choice[0]] }); }}>Héberger une partie</button>
            <span>ou</span>
            <input className="code" placeholder="CODE" value={code} maxLength={8} onChange={e => setCode(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && code.trim() && onOnline({ mode: 'join', code, name: names[0].trim() || 'Joueur 1', deck: decks[choice[0]] })} />
            <button className="btn" disabled={!code.trim()} onClick={() => onOnline({ mode: 'join', code, name: names[0].trim() || 'Joueur 1', deck: decks[choice[0]] })}>Rejoindre</button>
          </div>
        </section>
        <p className="menu-hint">« Créer un deck » utilise les cartes du set « D’un monde à l’autre », livrées avec le logiciel. Les decks du deckbuilder s’importent avec « Exporter pour le jeu ».</p>
        <p className="menu-hint">{imageCount() ? `${imageCount()} illustrations chargées.` : 'Pas encore d’illustrations : importe un export de bibliothèque du deckbuilder (Card Studio → Exporter JSON).'}</p>
      </div>
      {showMats && <PlaymatPicker onClose={() => setShowMats(false)} />}
    </div>
  );
}
