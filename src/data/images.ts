/* ==========================================================================
   Illustrations des cartes.
   Elles ne sont pas livrées avec le logiciel (trop lourdes) : on les importe
   une fois depuis un export de bibliothèque du deckbuilder, et elles sont
   gardées dans le navigateur de l'application (IndexedDB).
   ========================================================================== */

import { useEffect, useState } from 'react';

const DB_NAME = 'gwb-game';
const STORE = 'images';
const images = new Map<string, string>();
const listeners = new Set<() => void>();
let loaded: Promise<void> | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Charge en mémoire les illustrations déjà importées (une seule fois). */
export function loadImages(): Promise<void> {
  loaded ??= openDb().then(db => new Promise<void>(resolve => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      images.set(String(cursor.key), String(cursor.value));
      cursor.continue();
    };
    req.onerror = () => resolve();
  })).catch(() => undefined).then(() => listeners.forEach(fn => fn()));
  return loaded;
}

export const cardImage = (id: string): string | undefined => images.get(id);
export const imageCount = () => images.size;

/** Importe les illustrations d'un export de bibliothèque du deckbuilder (.json). Renvoie le nombre d'images. */
export async function importLibraryImages(file: File): Promise<number> {
  const pack = JSON.parse(await file.text()) as { format?: string; customCards?: { id?: string; image?: string }[]; editedBase?: Record<string, { image?: string }> };
  if (pack?.format !== 'gwendalavirs-battle-library') throw new Error("Ce fichier n'est pas un export de bibliothèque du deckbuilder.");
  const entries: [string, string][] = [];
  for (const c of pack.customCards ?? []) if (c?.id && typeof c.image === 'string' && c.image.startsWith('data:image')) entries.push([String(c.id), c.image]);
  for (const [id, c] of Object.entries(pack.editedBase ?? {})) if (typeof c?.image === 'string' && c.image.startsWith('data:image')) entries.push([id, c.image]);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    for (const [id, img] of entries) tx.objectStore(STORE).put(img, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  for (const [id, img] of entries) images.set(id, img);
  listeners.forEach(fn => fn());
  return entries.length;
}

/** Re-rend le composant quand des illustrations arrivent. */
export function useImagesVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const fn = () => setVersion(v => v + 1);
    listeners.add(fn);
    loadImages();
    return () => { listeners.delete(fn); };
  }, []);
  return version;
}
