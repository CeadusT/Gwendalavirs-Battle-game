import { useState } from 'react';
import { createGame } from './engine/game';
import { randomSeed } from './engine/rng';
import type { DeckList, GameState } from './engine/types';
import { Menu, type MatchSetup } from './ui/Menu';
import { GameScreen } from './ui/GameScreen';
import { DeckEditor } from './ui/DeckEditor';
import { loadImportedDecks, saveImportedDecks } from './data/deckStore';

export function App() {
  const [setup, setSetup] = useState<MatchSetup | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  // Éditeur de deck : undefined = fermé, null = nouveau deck.
  const [editing, setEditing] = useState<DeckList | null | undefined>(undefined);
  const [menuKey, setMenuKey] = useState(0);

  const start = (s: MatchSetup) => {
    setSetup(s);
    const decks: [DeckList, DeckList] = [s.players[0].deck, s.players[1].deck];
    setGame(createGame({ decks, names: [s.players[0].name, s.players[1].name], seed: randomSeed(), firstPlayer: Math.random() < 0.5 ? 0 : 1 }));
  };

  if (editing !== undefined) {
    return (
      <DeckEditor
        initial={editing}
        onCancel={() => setEditing(undefined)}
        onSave={deck => {
          const others = loadImportedDecks().filter(d => d.name !== deck.name && d.name !== editing?.name);
          saveImportedDecks([...others, deck]);
          setEditing(undefined);
          setMenuKey(k => k + 1);
        }}
      />
    );
  }
  if (!setup || !game) return <Menu key={menuKey} initial={setup} onStart={start} onEditDeck={setEditing} />;
  return <GameScreen key={game.rng + ':' + game.players[0].name} initial={game} hotseat={setup.hotseat} onRematch={() => start(setup)} onQuit={() => setGame(null)} />;
}
