# Gwendalavir’s Battle — logiciel de jeu

Application à installer (Windows, macOS, Linux) pour jouer à **Gwendalavir’s Battle**, le TCG.
Les decks se construisent dans le [deckbuilder](https://ceadust.github.io/Gwendalavirs-Battle/), puis s’importent ici.

Version actuelle : **0.11**.
- Partie locale à deux joueurs sur le même ordinateur, **ou en ligne** : un joueur héberge et donne un code, l’autre le tape pour rejoindre.
- Plateau façon Hearthstone et règles actuelles (mana légendaire, Spire qui monte seule, Interception).
- Le set « D’un monde à l’autre » est intégré, avec un éditeur de deck.
- Set « D’un monde à l’autre » à jour (141 cartes, dont les Dagues et les Marchombres).
- **Les effets des cartes du set 1 s’appliquent tout seuls** : blessures, pioche, jetons, Spire, déclencheurs, pouvoirs des Héros, Ultimes, capacités activées. Quand un effet demande un choix (une cible, une option, des cartes), une question s’affiche et les cibles possibles s’allument en doré.

## Ce qui marche déjà

- **Menu** : nom des joueurs, choix d’un deck (2 decks de démonstration), import des decks exportés par le deckbuilder (*Exporter → Logiciel de jeu (.json)*), gardés d’une partie à l’autre.
- **Plateau** (scène 1920 × 1080 mise à l’échelle de la fenêtre) :
  - Spires des deux joueurs en jauges verticales à gauche ;
  - une ligne de 6 emplacements par joueur ;
  - Héros au centre de son camp (PV, boucliers, ATK, rond du pouvoir) ;
  - les 3 légendaires (la mana) à droite du Héros ;
  - main en éventail en bas, main adverse face cachée en haut ;
  - deck et défausse à droite, bouton « Fin du tour ».
- **Survol** : toute carte visible s’agrandit pour être lue en entier.
- **Mulligan** : jusqu’à 3 cartes au début de la partie.
- **Jouer une carte** : la glisser sur son terrain ou cliquer dessus ; son coût engage automatiquement des cartes de mana.
- **Attaquer** : glisser un Personnage (ou son Héros) sur une cible, ou cliquer l’attaquant puis la cible. Les cibles possibles s’allument.
- **Interception** : quand ton Héros est attaqué, une fenêtre te propose les cartes qui peuvent intercepter.
- **Réaction adverse** : le bouton passe la main à l’autre joueur pour qu’il joue une carte rapide avec sa mana restante.
- **Ultime** : clic sur une légendaire en Spire 6 → « Jouer l’Ultime ».
- **Effets automatiques** : jouer une carte, utiliser le pouvoir du Héros (son coût est sur le bouton), jouer un Ultime ou une capacité (clic sur la carte du terrain → menu) lance l’effet. Les déclencheurs (« quand un allié meurt… », « quand la Spire change… ») se résolvent seuls, dans l’ordre.
- **Fenêtre de réponse** : quand l’adversaire attaque ou joue un Dessin, tu peux répondre avec une carte rapide (Blindage, Mur d’eau…) avant que ça se résolve.
- **Historique** des cartes jouées, et la carte jouée par l’adversaire s’affiche au milieu quelques secondes.
- Spire 6 : jouer un Ultime est obligatoire. Pas de soin au-delà des PV de départ. Plus de « bac à sable » (triche).
- **Annuler** la dernière action (bouton ou Ctrl+Z) et **écran « passe l’ordinateur »** pour ne pas voir la main de l’autre.

## Jouer en ligne

1. Dans le menu, choisis ton nom et ton deck (joueur 1).
2. L’un clique **Héberger une partie** : un code de 5 lettres s’affiche.
3. L’autre tape ce code et clique **Rejoindre**. La partie démarre aussitôt.

Les deux ordinateurs se parlent directement (WebRTC). Le service gratuit PeerJS sert seulement à se trouver grâce au code : il n’y a aucun serveur de jeu à laisser allumé. L’ordinateur de l’hôte fait tourner la partie. Chacun voit ses propres illustrations. Les deux joueurs doivent avoir la même version du logiciel. Sur certains réseaux très fermés (entreprise, école), la connexion directe peut échouer.

## Règles

Toutes les valeurs sont dans [`src/engine/rules.ts`](src/engine/rules.ts) : modifie-les, le jeu suit.

| Règle | Fonctionnement |
|---|---|
| Victoire | Faire tomber les PV du Héros adverse à 0 |
| Début de partie | Premier joueur : 3 cartes, Spire 0. Second : 5 cartes, Spire 1 |
| Mulligan | Jusqu’à 3 cartes mises de côté, on en repioche autant, puis elles sont remélangées dans le deck |
| Début du tour | Tout se redresse (cartes, Héros, mana). À partir de son 2e tour : la Spire monte de 1 et on pioche 2 cartes |
| Main | 6 cartes maximum en fin de tour (on choisit les cartes à défausser) |
| Mana | Les 3 légendaires du deck : 3 mana par tour. La mana non utilisée sert aux cartes rapides pendant le tour adverse, sinon elle est perdue. Un deck avec moins de 3 légendaires reçoit des cartes « Mana » sans Ultime |
| Cartes rapides | Instantané, Rapide ou carte avec une Réaction : jouables pendant le tour adverse |
| Spire | 0 à 6. « Spire X — » = bonus seulement exactement à la Spire X |
| Ultime | En Spire 6, une légendaire de mana se joue en Ultime, puis passe face cachée (toujours de la mana, plus d’Ultime). La Spire redescend ensuite à 0 (réglable : `spireAfterUltimate`) |
| Terrain | 6 emplacements pour les Personnages, Objets et Dessins éternels. Les Dessins normaux n’en prennent pas |
| Personnages | Arrivent redressés mais ne peuvent ni attaquer ni utiliser leur effet ce tour-là. Attaquer ou utiliser l’effet les engage |
| Combat | On n’attaque que les cartes engagées ; le Héros adverse, à tout moment. La carte attaquée réplique avec son ATK |
| Interception | Mot-clé : quand le Héros allié est attaqué, la carte (redressée) peut s’engager pour prendre l’attaque et répliquer. Contre un Dessin, la redirection se fait à la main |
| Héros | Attaque tant qu’il a de l’ATK (carte + armes + bonus), puis s’engage. Une arme perd 1 durabilité par attaque. Pouvoir : une fois par tour (rond à côté du portrait) |
| Boucliers | 1 bouclier absorbe 1 blessure faite au Héros |
| Mots-clés automatiques | Fonceur, Interception, Vigueur, Robuste, Portée, Immunité au combat, Éternel |
| Unique | Une carte « unique » ne peut pas être deux fois sur le terrain du même joueur |

## Lancer le projet (développeurs)

Il faut [Node.js](https://nodejs.org) 22 ou plus.

```bash
npm install        # une seule fois
npm run dev        # ouvre l'application avec rechargement automatique
npm test           # tests du moteur de règles
npm run package    # crée l'installateur pour ton système dans release/
```

`npm run dev:web` ouvre la même interface dans un navigateur (http://localhost:5173), sans Electron.

### Installateurs automatiques

Le workflow GitHub [`.github/workflows/build.yml`](.github/workflows/build.yml) compile les installateurs Windows (`.exe`), macOS (`.dmg`) et Linux (`.AppImage`).
- **À la main :** onglet *Actions* → *Installateurs* → *Run workflow*. Les fichiers apparaissent en bas de la page du lancement.
- **Automatiquement :** quand un tag `v0.2.0` (etc.) est poussé. Les fichiers sont joints à la release.

Les installateurs ne sont pas signés :
- Windows affiche « Windows a protégé votre ordinateur » : *Informations complémentaires* → *Exécuter quand même*.
- macOS : clic droit → *Ouvrir*.

## Organisation du code

```
electron/             fenêtre de l'application (Electron), sécurisée : pas d'accès Node depuis l'interface
src/engine/           moteur de règles, indépendant de l'affichage
  rules.ts            réglages des règles
  types.ts            état d'une partie, actions
  game.ts             createGame() et applyAction(état, action) → nouvel état
  cards.ts            lecture des cartes et des fichiers deck
  rng.ts              hasard reproductible (même graine = même partie)
  game.test.ts        tests
src/ui/               interface React (menu, plateau, carte, menu clic droit)
src/data/             decks de démonstration, decks importés
src/styles/           styles ; card.css est une copie de la charte des cartes du deckbuilder
src/assets/fonts/     polices des cartes (SIL OFL)
```

Le moteur ne connaît pas l’affichage :
- il reçoit un état et une action, et renvoie un nouvel état ;
- c’est ce qui permettra d’ajouter plus tard le jeu en ligne (le serveur fera tourner le même moteur), une IA ou un replay.

Pour programmer l’effet d’une carte, il faudra ajouter une action dans `types.ts` et la traiter dans `game.ts`. Le bac à sable reste disponible pour tout le reste.

## Format du fichier deck

```json
{
  "format": "gwendalavirs-battle-deck",
  "version": 1,
  "name": "Mon deck",
  "hero": { "id": "base-0", "name": "…", "type": "Héros", "health": 20, "…": "…" },
  "cards": [{ "card": { "id": "base-3", "name": "…", "spire": 2, "attack": 2, "health": 3, "…": "…" }, "quantity": 3 }]
}
```

Chaque carte est copiée en entier dans le fichier, illustration comprise. Le jeu n’a donc pas besoin de la bibliothèque du deckbuilder.
