import { useEffect, useRef, useState } from 'react';
import { createGame } from './engine/game';
import { randomSeed } from './engine/rng';
import type { DeckList, GameState, PlayerIndex } from './engine/types';
import { Menu, type MatchSetup, type OnlineRequest } from './ui/Menu';
import { GameScreen } from './ui/GameScreen';
import { DeckEditor } from './ui/DeckEditor';
import { Lobby } from './ui/Lobby';
import { loadImportedDecks, saveImportedDecks } from './data/deckStore';
import { DEMO_DECKS } from './data/demoDecks';
import { refreshDeck } from './data/pool';
import { DeckLibrary } from './ui/DeckLibrary';
import { SettingsTab, playTrack } from './ui/audio';
import { getPlaymat } from './ui/playmat';
import { OnlineSession, type Status } from './net/online';

interface OnlineGame {
  request: OnlineRequest;
  status: Status;
  state: GameState | null;
  seat: PlayerIndex;
  notice: string | null;
}

export function App() {
  const [setup, setSetup] = useState<MatchSetup | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  // Éditeur de deck : undefined = fermé, null = nouveau deck.
  const [editing, setEditing] = useState<DeckList | null | undefined>(undefined);
  const [menuKey, setMenuKey] = useState(0);
  const [online, setOnline] = useState<OnlineGame | null>(null);
  const session = useRef<OnlineSession | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // Écran « Deckbuilder » : la liste des decks, ouvert depuis le menu.
  const [library, setLibrary] = useState(false);

  const start = (s: MatchSetup) => {
    setSetup(s);
    // Les cartes des decks importés sont remplacées par leur version à jour.
    const decks: [DeckList, DeckList] = [refreshDeck(s.players[0].deck), refreshDeck(s.players[1].deck)];
    setGame(createGame({ decks, names: [s.players[0].name, s.players[1].name], seed: randomSeed(), firstPlayer: Math.random() < 0.5 ? 0 : 1, mats: [getPlaymat(), getPlaymat()] }));
  };

  const goOnline = (request: OnlineRequest) => {
    session.current?.close();
    setOnline({ request, status: { kind: 'connecting' }, state: null, seat: request.mode === 'host' ? 0 : 1, notice: null });
    const me = { name: request.name, deck: refreshDeck(request.deck), mat: getPlaymat() };
    const callbacks = {
      status: (status: Status) => setOnline(o => (o ? { ...o, status, notice: status.kind === 'closed' && o.state ? status.reason : o.notice } : o)),
      state: (state: GameState, seat: PlayerIndex) => setOnline(o => (o ? { ...o, state, seat } : o)),
      error: (message: string) => setToast(message),
    };
    session.current = request.mode === 'host' ? OnlineSession.host(me, callbacks) : OnlineSession.join(request.code ?? '', me, callbacks);
  };

  const leaveOnline = () => {
    session.current?.close();
    session.current = null;
    setOnline(null);
    setMenuKey(k => k + 1);
  };

  useEffect(() => {
    // Fermer la fenêtre prévient l'adversaire tout de suite.
    const bye = () => session.current?.close();
    window.addEventListener('beforeunload', bye);
    return () => { window.removeEventListener('beforeunload', bye); bye(); };
  }, []);
  // Musique : Neutral pendant une partie, Lobby partout ailleurs.
  const inGame = !!(online ? online.state : setup && game);
  useEffect(() => { playTrack(inGame ? 'neutral' : 'lobby'); }, [inGame]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  if (editing !== undefined) {
    return (
      <DeckEditor
        initial={editing}
        onCancel={() => setEditing(undefined)}
        onSave={deck => {
          // Le deck modifié remplace son ancienne version ; jamais un autre deck du même nom.
          const others = loadImportedDecks().filter(d => d.name !== editing?.name);
          const taken = new Set([...DEMO_DECKS, ...others].map(d => d.name.trim().toLowerCase()));
          let name = deck.name.trim() || 'Nouveau deck';
          for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${deck.name.trim() || 'Nouveau deck'} (${n})`;
          saveImportedDecks([...others, { ...deck, name }]);
          setEditing(undefined);
          setMenuKey(k => k + 1);
        }}
      />
    );
  }

  if (library) return <DeckLibrary onEdit={setEditing} onBack={() => { setLibrary(false); setMenuKey(k => k + 1); }} />;

  if (online) {
    if (!online.state) return <Lobby status={online.status} mode={online.request.mode} onCancel={leaveOnline} />;
    return (
      <>
        <GameScreen
          initial={online.state}
          hotseat={false}
          onRematch={() => session.current?.newGame()}
          onQuit={leaveOnline}
          online={{ seat: online.seat, state: online.state, isHost: online.request.mode === 'host', act: a => (session.current ? session.current.act(a) : 'Connexion perdue.'), notice: online.notice }}
        />
        {toast && <div className="toast toast--app">{toast}</div>}
      </>
    );
  }

  if (!setup || !game) return <><Menu key={menuKey} initial={setup} onStart={start} onOnline={goOnline} onEditDeck={setEditing} onLibrary={() => setLibrary(true)} /><div className="app-settings"><SettingsTab /></div></>;
  return <GameScreen key={game.rng + ':' + game.players[0].name} initial={game} hotseat={setup.hotseat} onRematch={() => start(setup)} onQuit={() => setGame(null)} />;
}
