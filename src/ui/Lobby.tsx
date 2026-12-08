import { useState } from 'react';
import type { Status } from '../net/online';

interface Props {
  status: Status;
  mode: 'host' | 'join';
  onCancel: () => void;
}

/** Salle d'attente du jeu en ligne : code à donner (hôte) ou connexion en cours (invité). */
export function Lobby({ status, mode, onCancel }: Props) {
  const [copied, setCopied] = useState(false);
  const copy = (code: string) => {
    navigator.clipboard?.writeText(code).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="lobby menu">
      <div className="lobby-box">
        {status.kind === 'connecting' && <h2>{mode === 'host' ? 'Création de la partie…' : 'Connexion à la partie…'}</h2>}
        {status.kind === 'waiting' && (
          <>
            <h2>Partie créée</h2>
            <p>Donne ce code à ton adversaire :</p>
            <div className="lobby-code">{status.code}</div>
            <p>En attente de ton adversaire… La partie commence dès qu’il rejoint.</p>
          </>
        )}
        {status.kind === 'playing' && <h2>Connecté ! La partie démarre…</h2>}
        {status.kind === 'closed' && (
          <>
            <h2>Connexion impossible</h2>
            <p>{status.reason}</p>
          </>
        )}
        <div className="dialog-buttons">
          {status.kind === 'waiting' && <button className="btn btn-primary" onClick={() => copy(status.code)}>{copied ? 'Code copié !' : 'Copier le code'}</button>}
          <button className="btn" onClick={onCancel}>{status.kind === 'closed' ? 'Retour au menu' : 'Annuler'}</button>
        </div>
      </div>
    </div>
  );
}
