# Audit du frontend : performances et stabilité

Audit de `frontend/src/` avant la livraison ([#458](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/issues/458)),
fait le 3 décembre 2026 sur `main` (après #481). L'audit ne corrige rien : chaque problème à
corriger a sa propre issue, citée dans le tableau ci-dessous.

## Résumé

| # | Gravité | Problème | Module | Issue |
|---|---|---|---|---|
| 1 | Bloquant | Un fichier avec une coordonnée très grande fait planter la fenêtre (mémoire saturée) | `store/` | #497 |
| 2 | Important | Chaque modification du schéma réoriente toutes les étiquettes (`orientLabels`) : 1,2 à 2,8 s par modification sur ladder-500 | `store/` | #498 |
| 3 | Important | Déposer une grande sélection relie ses broches aux fils (`connectPinsOnWires`) en 7 s par passe sur ladder-500 | `store/` | #499 |
| 4 | Important | Zoom, déplacement de la vue et annulation refont le rendu de tous les composants : 330 ms par image sur ladder-500 | `editor/` | #500 |
| 5 | Moyen | Pas de limite d'erreur autour de toute l'application : une exception hors des panneaux laisse l'écran blanc | `main.tsx`, `App.tsx` | à créer (propriétaire à décider) |
| 6 | Moyen | Très longs transitoires : 2,2 s d'affichage et 540 Mo de mémoire pour 8 traces de 1 000 000 de points | `plot/` | #501 |
| 7 | Mineur | Un fichier dont deux éléments ont le même identifiant est accepté | `store/` | #502 |
| 8 | Mineur | Avertissement React `border` / `borderColor` sur le bouton « Animer le courant » (même mélange dans `plot/` et `App.tsx`) | `editor/`, `plot/` | #503 |

ladder-500 est le plus gros schéma de test : 1 503 symboles, dont 751 étiquettes, et 1 002 fils
(voir la méthode). Les temps de l'éditeur sont mesurés en mode développement : un build est plus
rapide pour la part React, pas pour les fonctions du store.

Ce qui va bien : pas de fuite mémoire mesurée, simulations relancées ou arrêtées sans état
incohérent, fichiers invalides refusés avec un message clair, couverture de tests de 93 % des
lignes, aucun avertissement React dans les tests.

## Méthode

Tout se reproduit avec les deux scripts de [`docs/audit-frontend/`](audit-frontend/) :

1. **Schémas de test.** [`gen_ladder.py`](audit-frontend/gen_ladder.py) écrit des échelles RC de
   taille croissante avec le générateur du skill `creer-circuit` (le schéma est vérifié par le
   backend) :

   ```powershell
   uv run --project backend python docs/audit-frontend/gen_ladder.py 100 300 500
   ```

   « 100 », « 300 » et « 500 » comptent les sources, résistances et condensateurs. Chacun
   apporte ses étiquettes, masses et fils (`c.place`), si bien que le schéma dessiné est plus
   gros :

   | Schéma | Symboles (dont étiquettes) | Fils |
   |---|---|---|
   | ladder-100 | 303 (151) | 202 |
   | ladder-300 | 903 (451) | 602 |
   | ladder-500 | 1 503 (751) | 1 002 |

2. **Mesures.** Copier les fichiers `.psice` et [`harness.js`](audit-frontend/harness.js) dans
   `frontend/public/audit-tmp/` (dossier à supprimer ensuite), lancer `pnpm dev --mode demo`
   (pas besoin du backend), puis dans la console du navigateur :

   ```js
   (0, eval)(await fetch("/audit-tmp/harness.js").then((r) => r.text()));
   await audit.all(500); // ouvre ladder-500, puis zoom, pan, survol, déplacement, annulation
   ```

   Chaque étape envoie un vrai événement (molette, souris, clavier), puis mesure le travail du
   fil principal en deux parts : **react** (de l'événement à la fin du rendu React qu'il
   déclenche) et **draw** (un dessin complet de la scène Konva, le travail de l'image suivante).
   Leur somme est le coût d'une image : 16,7 ms pour 60 images/s. Cette mesure ne dépend pas de
   la cadence d'affichage, que le navigateur ralentit quand la fenêtre est cachée. Les chiffres
   sont des médianes sur 6 à 15 répétitions, mesurées avec le serveur de développement (React en
   mode développement, plus lent que le build) sur la machine de développement. D'une série à
   l'autre, les temps varient jusqu'au double (ouverture de ladder-500 : 1,8 s puis 3,4 s) :
   ce sont des ordres de grandeur.

3. **Fonctions du store.** Le temps de chaque fonction pure (`orientLabels`, `layoutCaptions`…)
   est mesuré en l'appelant directement sur le document ouvert
   (`await import("/src/store/index.ts")` dans la console).

4. **Couverture et build** : `pnpm test:coverage` et `pnpm build`.

Non couvert : le temps de démarrage dans pywebview (application construite par `build.ps1`) et
le comportement avec un backend lent en cours de session. Ce dernier point a été vérifié à la
lecture du code et par les tests de `api/client.test.ts`, pas mesuré.

## Performances

### Éditeur

Coût d'une image (react + draw, en ms ; entre parenthèses, la part de React) :

| Action | Vide | ladder-100 | ladder-300 | ladder-500 |
|---|---|---|---|---|
| Ouverture du fichier | – | 398 | 710 | 1 793 |
| Zoom (molette) | 3 | 32 (25) | 95 (78) | 351 (322) |
| Déplacement de la vue (bouton du milieu) | 2 | 29 (23) | 97 (80) | 334 (305) |
| Survol du schéma | 0 | 6 (1) | 19 (3) | 30 (4) |
| Tout déplacer d'un cran (flèche) | 0 | 118 (109) | 890 (873) | 2 350 (2 307) |
| Annuler (Ctrl+Z) | – | 42 | 164 | 371 (340) |

L'annulation est mesurée sur six modifications séparées (une valeur de résistance chacune),
annulées une à une ; le store la fait en moins d'une milliseconde, le reste est le rendu.

Déposer **un seul** composant déplacé dans ladder-500 bloque l'interface 1,4 s (surtout
`orientLabels`). Déposer **toute** la sélection (souris, pas flèches) la bloque plus de 7 s :
les deux passes de `connectPinsOnWires` puis `orientLabels`.

#### 2. `orientLabels` à chaque modification

Toute modification passe par `tidy` ([`editorStore.ts:432`](../frontend/src/store/editorStore.ts)),
qui finit par `orientLabels` ([`document.ts:1878`](../frontend/src/store/document.ts)). Pour
chaque étiquette, `labelBlockedDirections` (ligne 1839) parcourt **tous** les fils (et recalcule
leur tracé) puis **tous** les composants : le coût est (nombre d'étiquettes) × (fils +
composants). ladder-500 en a beaucoup (751) : un circuit de même taille câblé à la main paie
moins, mais le coût reste quadratique. Mesures sur ladder-500 (deux séries) :

| Fonction | ms |
|---|---|
| `orientLabels` | 1 203 / 2 806 |
| `layoutCaptions` | 44 |
| `straightenWires`, `normalizeContacts`, `mergeOverlappingWires`, `removeHiddenWires` | 2 à 8 chacune |

Piste : construire une seule fois, par appel, l'index des extrémités de fils et des broches par
position, ou ne réorienter que les étiquettes touchées par la modification.

#### 3. `connectPinsOnWires` sur une grande sélection

Au dépôt d'une sélection déplacée à la souris, `moveSelection`
([`editorStore.ts:511`](../frontend/src/store/editorStore.ts)) appelle deux fois
`connectPinsOnWires`, une fois pour les composants et une fois pour les fils de la sélection.
Sur ladder-500 entièrement sélectionné, chaque passe prend 7,2 s ; avec un seul composant, 4 ms.
Le coût grandit donc avec la taille de la sélection multipliée par celle du schéma. `freeMove`
reste rapide (52 ms). Les flèches du clavier ne passent pas par là (2,3 s par cran, surtout
`orientLabels` et le rendu).

Piste : indexer une fois les fils par point de grille au lieu de les parcourir pour chaque
broche.

#### 4. Tout est redessiné au zoom, au déplacement de la vue et à l'annulation

La vue (`viewport`) est un état de `Editor` : chaque mouvement de molette ou de souris pendant
un déplacement de la vue refait le rendu de tout l'éditeur, donc de chaque `ComponentSymbol`
(aucun n'est mémoïsé, et leurs fonctions `onDrag`, `onSelect`… sont recréées à chaque rendu,
[`Editor.tsx:984`](../frontend/src/editor/Editor.tsx)), de chaque fil (`wirePath` et
`connectionDots` recalculés dans [`Wires.tsx`](../frontend/src/editor/Wires.tsx)) et de chaque
nœud Konva (tableaux `points` et `dash` neufs à chaque rendu). Or le contenu ne change pas :
seuls `x`, `y` et `scale` du `Stage` changent. La part de React grandit plus vite que le schéma
(23 → 80 → 305 ms pour 303 → 903 → 1 503 symboles).

Le dessin Konva lui-même reste raisonnable (6 à 28 ms), comme le survol, qui ne refait pas le
rendu des composants. Une annulation ne coûte rien dans le store mais refait elle aussi tout le
rendu (371 ms sur ladder-500).

Piste : sortir le contenu du schéma dans un composant mémoïsé qui ne dépend pas de la vue (ou
mémoïser `ComponentSymbol` et `Wires` avec des fonctions stables), pour que zoomer ne change
que le `Stage`.

### Courbes

Résultat transitoire synthétique de 8 traces injecté dans le store (`setSimulation`) :

| Points par trace | Affichage du résultat | Zoom molette (une étape) | Mémoire JS |
|---|---|---|---|
| 100 000 | 152 ms | 24 ms | – |
| 1 000 000 | 2 180 ms | 88 ms | 540 Mo |

#### 6. Très longs transitoires

Au-delà de 200 000 points, l'application prévient déjà que la simulation sera longue
(`SLOW_POINTS`), mais le backend accepte plus. À 1 000 000 de points, l'affichage prend 2,2 s et
la mémoire JS monte à 540 Mo. Piste : réduire les points envoyés à uPlot à ce que la largeur
du graphique peut montrer (décimation min/max par pixel), en gardant les données complètes pour
l'export CSV et les curseurs.

### Annuler / rétablir

L'historique garde au plus 100 états (`HISTORY_LIMIT`). Les documents sont immuables et
partagent leurs parties inchangées : une étape ne copie que ce qui a changé. Mesure : 100
modifications séparées sur ladder-100 ajoutent 6 Mo à la mémoire JS (124 → 130 Mo). L'état
restauré ne repasse pas par `tidy` : le store annule en moins d'une milliseconde. Seul le rendu
coûte (problème 4).

### Build

| Fichier | Taille | gzip |
|---|---|---|
| `index-*.js` | 849 kB | 264 kB |
| `uPlot.esm-*.js` | 51 kB | 22 kB |
| `index-*.css` | 1,8 kB | 0,7 kB |

Build en 3,6 s, sans avertissement de taille. Un seul gros fichier JS ne gêne pas une
application locale (pas de réseau) ; pas d'action proposée.

## Stabilité

### Fuites mémoire

Huit cycles « ouvrir ladder-100, afficher un transitoire de 8 × 100 000 points, nouveau
schéma » : la mémoire JS passe de 204 Mo à 78 Mo (elle baisse, le ramasse-miettes récupère
tout) et aucune instance uPlot ne reste dans la page. À la lecture : chaque `addEventListener`
de `editor/`, `plot/` et `layout/` a son `removeEventListener` au démontage, l'instance uPlot
est détruite (`TranChart.tsx:918`), les `requestAnimationFrame` et les minuteries sont annulés.
Pas de fuite trouvée.

### Requêtes et backend

- Backend absent au démarrage : l'écran « Impossible de charger la bibliothèque de
  composants » s'affiche avec un bouton « Réessayer ». Correct.
- Simulation lancée trois fois de suite pendant qu'elle tourne : elle s'arrête puis repart,
  sans erreur affichée ni état « en cours » bloqué. `runSimulation` annule la requête précédente
  (`AbortController`), ignore une réponse arrivée après un arrêt et refuse un résultat si le
  schéma a changé entre-temps.
- Délai dépassé, serveur injoignable, réponse HTTP en erreur ou JSON illisible : chaque cas
  donne un message en français (`api/client.ts`). La forme du JSON n'est pas vérifiée à
  l'exécution (`as T`) : une réponse valide mais inattendue serait rattrapée par la limite
  d'erreur du panneau des résultats (non testé).

### Fichiers invalides

| Fichier | Résultat |
|---|---|
| Pas du JSON, vide, format inconnu, version future | Refusé, message clair |
| Type de composant inconnu | Refusé (« type de composant inconnu ») |
| Fil vers un composant ou une broche absents | Refusé |
| Position non entière, paramètre non textuel | Refusé |
| **Deux composants avec le même `id`** | **Accepté** (problème 7) |
| **Composant à x = 10⁷** | **La page plante** (problème 1) |

#### 1. Plantage sur une coordonnée très grande

`readDoc` vérifie qu'une position est entière, pas qu'elle reste dans une plage raisonnable.
À l'ouverture, `tidy` appelle `removeHiddenWires`
([`document.ts:1367`](../frontend/src/store/document.ts)), dont `unitSteps` (ligne 1336) crée
une chaîne par pas de grille le long de chaque fil. Un composant placé à x = 10⁷ allonge ses
fils d'autant : des dizaines de millions de chaînes, la mémoire sature et la page plante (avec
x = 10⁵, l'ouverture prend 0,9 s ; avec 10⁷ ou 10⁸, elle plante). Dans l'application, c'est la
fenêtre pywebview qui devient blanche. Un fichier abîmé ou écrit à la main suffit.

Pistes : refuser à la lecture une coordonnée hors d'une plage (par exemple ±10 000 unités de
grille), et faire travailler `removeHiddenWires` sur les segments plutôt que pas à pas.

#### 7. Identifiants en double

Un fichier dont deux composants ont le même `id` s'ouvre : React signale des clés en double
(`Encountered two children with the same key`), et l'éditeur, qui retrouve les éléments par
leur `id`, ne peut plus les distinguer (non vérifié en détail). Piste : refuser le fichier dans
`readDoc`, comme un fil relié à un composant absent.

### Limites d'erreur

`PanelErrorBoundary` entoure chaque panneau (schéma, palette, propriétés, résultats, barres
d'outils et d'état), avec « Réessayer » et « Enregistrer une copie du schéma ». Mais rien
n'entoure `LibraryGate`, le squelette de `App` (disposition, séparateurs, poignées), le bouton
« Animer le courant », ni les boîtes de dialogue (`CloseDialog`, `RecoveryPrompt`,
`TeamDialog`) : une exception de rendu là démonte toute l'application et laisse l'écran blanc,
sans proposer d'enregistrer le travail.

#### 5. Limite d'erreur générale

Piste : une limite d'erreur autour de `<App />` dans `main.tsx`, qui propose « Enregistrer une
copie du schéma » (le store reste en mémoire) et « Recharger ». La récupération après
plantage (`recovery.ts`) couvre déjà le cas où la fenêtre est fermée.

### Avertissements de la console

En usage normal (ouvrir un exemple, simuler, animer le courant, l'arrêter), un seul :

#### 8. `border` et `borderColor`

`Removing borderColor border… don't mix shorthand and non-shorthand properties` : le bouton
« Animer le courant » ajoute `borderColor` par-dessus le `border` du style de la barre d'outils
quand l'animation est active, puis le retire
([`AnimationControls.tsx:71`](../frontend/src/editor/AnimationControls.tsx)) ; React prévient
que la bordure peut alors être mal mise à jour. Le même mélange existe dans `App.tsx` (`PRESSED`),
`TranChart.tsx` et `PlotExportButton.tsx`. Piste : remplacer `border` par `borderWidth`,
`borderStyle` et `borderColor`.

Aucun avertissement React dans les 829 tests.

## Qualité du code

| Dossier | Lignes couvertes | Branches |
|---|---|---|
| Tout `src/` | 93,5 % | 83,8 % |
| `src/store/` | 98,7 % | 90,2 % |
| `src/layout/` | 95,4 % | 94,2 % |
| `src/editor/` | 89,6 % | 78,4 % |
| `src/plot/` | 90,7 % | 79,8 % |
| `src/api/` | 100 % | 92,2 % |

Aucun fichier de `src/store/` ou `src/layout/` sous 80 %. Les cas limites manquants sont ceux
de ce rapport : grands schémas (aucun test de performance), coordonnées extrêmes et identifiants
en double à la lecture d'un fichier.

Remarque sans issue : les raccourcis clavier de `Editor.tsx` et `StatusBar.tsx` appellent
`target.closest(...)` en supposant que la cible est un élément. Un `keydown` envoyé à `window`
(par un script, jamais par le clavier) lève une `TypeError`.
