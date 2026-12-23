---
title: Format de schéma
description: Vue d'ensemble du format de fichier .psice (version 2) — composants, fils, jonctions, bibliothèque.
---

:::note[Source de référence]
Cette page résume le format. La spécification complète, avec tous les cas particuliers, est
[`docs/format-schema.md`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/docs/format-schema.md),
et la vérité exécutable est dans les modèles Pydantic de `backend/app/models/`.
:::

Un fichier de schéma s'appelle `.psice` et contient du JSON (les anciens fichiers `.psice.json`
s'ouvrent toujours).

Un schéma Psice est un **graphe** : des **composants** qui ont des **broches**, et des **fils**
qui relient deux extrémités. **Chaque fil dit explicitement à quoi il est accroché** : le backend
n'a aucun calcul géométrique à faire, et un composant déplacé garde ses fils.

## Structure d'un fichier

```json
{
  "version": 2,
  "title": "Circuit RC",
  "components": [ ... ],
  "junctions": [ ... ],
  "wires": [ ... ],
  "texts": [ ... ],
  "parameters": [ ... ]
}
```

| Clé          | Contenu                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------- |
| `version`    | `2`, augmentée à chaque changement incompatible                                          |
| `title`      | Facultatif ; devient l'en-tête de la netlist (`* Circuit RC`)                            |
| `components` | Les composants posés, y compris masses et étiquettes                                     |
| `junctions`  | Les points où des fils se rejoignent hors d'une broche (un « T »)                        |
| `wires`      | Les fils                                                                                 |
| `texts`      | Facultatif ; texte libre décoratif et sa mise en forme, ignoré par la netlist            |
| `parameters` | Facultatif ; paramètres du schéma pour les valeurs écrites comme formule (voir plus bas) |

L'**analyse** n'est pas dans le schéma : elle est envoyée à côté
(`{ schematic, analysis }`, voir [API du backend](/projet-gazouza/developpeurs/api/)).

Les clés inconnues sont **ignorées** sans erreur, pour qu'un fichier enregistré par une version
plus récente de l'éditeur s'ouvre quand même.

## Composants

```json
{
  "id": "c2",
  "type": "resistor",
  "name": "R1",
  "position": { "x": 4, "y": 2 },
  "rotation": 90,
  "mirror": false,
  "params": { "resistance": "1k" }
}
```

| Champ                         | Règle                                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                          | Identifiant interne, unique et stable (`c1`, `c2`…), jamais affiché                                                                                                                                          |
| `type`                        | Un type de la bibliothèque (`resistor`, `voltage_source`, `ground`, `label`…)                                                                                                                                |
| `name`                        | Nom unique qui commence par le préfixe du type, sauf pour un ampli-op ou un transformateur (sous-circuit `X`) : nom libre (`U1`, `T1`), écrit `XU1`, `XT1` dans la netlist ; absent pour `ground` et `label` |
| `position`                    | En unités de grille (entiers), l'axe _y_ vers le bas                                                                                                                                                         |
| `rotation`                    | `0`, `90`, `180` ou `270`, sens horaire ; aussi `45`, `135`, `225`, `315` (broches arrondies en s'éloignant de zéro)                                                                                         |
| `mirror`                      | Miroir horizontal, appliqué **avant** la rotation                                                                                                                                                            |
| `params`                      | Valeurs **telles que tapées** (`"10k"`, `"1u"`) ; l'éditeur écrit tous les défauts à la pose                                                                                                                 |
| `name_offset`, `value_offset` | Facultatifs : position du nom et de la valeur placés à la main (centre du texte, en cases, décimales permises, dans le repère du composant). Absents : placement automatique                                 |

## Fils et jonctions

Une extrémité de fil (`from`, `to`) a l'une de ces trois formes :

| Forme      | Exemple                                              |
| ---------- | ---------------------------------------------------- |
| Broche     | `{ "comp": "c1", "pin": "+" }`                       |
| Jonction   | `{ "junction": "j1" }`                               |
| Bout libre | `{ "x": 6, "y": 2 }` (avertissement `WIRE_DANGLING`) |

```json
{ "id": "w7", "from": { "comp": "c3", "pin": "1" }, "to": { "junction": "j1" },
  "points": [ { "x": 6, "y": 4 } ] }
```

`points` ne contient que les **coudes**, pour le dessin ; la netlist l'ignore. Un fil lâché au
milieu d'un autre est **coupé en deux** par l'éditeur, avec une jonction : le backend ne voit
jamais de « fil sur fil ».

## Paramètres

```json
"parameters": [{ "name": "Rbase", "value": "1k" }]
```

Une valeur de composant écrite entre accolades est une formule des paramètres :
`"resistance": "{2*Rbase}"`. Un paramètre (`name` : lettres, chiffres et `_`, casse ignorée)
vaut un nombre (`1k`) ou une formule des autres (`2*Rbase`). La netlist reçoit une ligne
`.param Rbase=1k` par paramètre, et `R1 in out {2*Rbase}`. Les règles complètes et les erreurs
(`BAD_PARAMETER`) sont dans
[`docs/format-schema.md`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/docs/format-schema.md),
section 4.

## Texte libre

```json
{ "id": "t1", "position": { "x": 2, "y": -4 }, "content": "Entrée\n10 V" }
```

Texte décoratif (titre, note…) : `position` est son coin haut gauche, `content` le texte tapé
(retours à la ligne compris, 2000 caractères au plus). La netlist l'ignore complètement.

Mise en forme : tous ces champs sont facultatifs, et un champ absent prend sa valeur par défaut
(un ancien fichier s'ouvre donc tel quel).

| Champ            | Valeurs                                                                                                     | Par défaut  |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | ----------- |
| `size`           | `"small"`, `"normal"`, `"large"`, `"title"`, ou la hauteur des lettres en unités de grille (de `0.3` à `5`) | `"normal"`  |
| `bold`, `italic` | `true` / `false`                                                                                            | `false`     |
| `align`          | `"left"`, `"center"`, `"right"` (alignement des lignes entre elles)                                         | `"left"`    |
| `color`          | `"default"`, `"red"`, `"blue"`, `"green"`, `"gray"`                                                         | `"default"` |
| `frame`          | `true` : une bordure autour du texte, sans fond                                                             | `false`     |
| `rotation`       | `0`, `90`, `180` ou `270` (degrés, sens antihoraire, autour de `position`)                                  | `0`         |
| `vertical`       | Sens de lecture à `90` et `270` : `"up"` (de bas en haut) ou `"down"` (de haut en bas)                      | `"up"`      |
| `mirror`         | `true` : retourné de gauche à droite, avant la rotation                                                     | `false`     |

La couleur est un **nom** de la palette, pas un code hexadécimal : l'éditeur choisit la nuance
selon le thème clair ou sombre. Le texte reste toujours lisible : `180` et `270` ne changent que
le côté où il s'étend, et `mirror` inverse ce côté et l'alignement affiché, sans retourner les
lettres. Le sens antihoraire (l'inverse des composants) garde le sens des anciens fichiers.

```json
{
  "id": "t2",
  "position": { "x": 0, "y": -8 },
  "content": "Filtre RC",
  "size": "title",
  "bold": true,
  "frame": true
}
```

## Bibliothèque

Chaque type de composant est décrit **une seule fois**, dans
`backend/app/netlist/library/<type>.json`, et servi à l'éditeur par `GET /api/library` :

```json
{
  "type": "resistor",
  "label": "Résistance",
  "prefix": "R",
  "pins": [ { "name": "1", "x": 0, "y": -2 }, { "name": "2", "x": 0, "y": 2 } ],
  "params": [ { "name": "resistance", "label": "Résistance", "unit": "Ω", "default": "1k" } ],
  "spice": "{name} {pin:1} {pin:2} {resistance}"
}
```

- `spice` est le modèle de ligne : `{name}`, `{pin:X}` (nœud de la broche X), `{param}`.
- Les sources ont en plus des `waveforms` (`dc`, `pulse`, `sin`, `pwl`), et chaque paramètre
  indique les formes d'onde qui l'utilisent. La forme d'onde `pwl` a un seul paramètre, `points`,
  de type (`kind`) `points` : des couples « temps valeur » (`"0 0 1m 5"`).
- Un paramètre de type `expression` est une formule de la source B de ngspice (`"2*v(in)"`) :
  tension d'un nœud nommé par une étiquette `v(in)`, courant d'une source de tension `i(V1)`,
  temps `time`.
- Un paramètre `optional` peut rester vide, ce qui veut dire « aucun » : la tension initiale
  d'une étiquette (`ic`, écrite en `.ic v(nœud)=…` dans une analyse `.tran`).
- Les modèles SPICE (`.model`, `.subckt`) sont écrits **dans** la bibliothèque (`models`) :
  jamais de `.include`.

## De schéma à netlist

1. **Vérifier** le schéma et collecter toutes les erreurs.
2. **Regrouper les broches en nœuds** (union-find sur les fils ; deux étiquettes de même nom
   sont reliées).
3. **Nommer les nœuds** : `0` pour la masse, puis le nom d'étiquette, sinon `n1`, `n2`… dans
   l'ordre des composants et de leurs broches.
4. **Écrire** l'en-tête, les lignes `.param` des paramètres, une ligne par composant, les modèles
   utilisés, la ligne d'analyse, puis `.end`.

```
* Circuit RC
V1 in 0 PULSE(0 5 0 1n 1n 10m 20m)
R1 in out 1k
C1 out 0 1u
.tran 10u 5m 0 10u
.end
```

Les exemples complets, entrée et sortie, sont dans
[`docs/exemples-netlist.md`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/docs/exemples-netlist.md)
et dans les [circuits de référence](/projet-gazouza/developpeurs/circuits-de-reference/).
