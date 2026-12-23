# Format de schéma Psice — version 2

Spécification du format de schéma `.psice` (version 2), implémentée par les modèles Pydantic de
`backend/app/models/` et les circuits de référence de `shared/fixtures/`.

## 1. Principe

Un schéma Psice est un **graphe** : des **composants** qui ont des **broches**, et des **fils** qui
relient deux extrémités. **Chaque fil dit explicitement à quoi il est accroché.**

- Le backend n'a **aucun calcul géométrique** à faire : pas de « est-ce que ce fil touche cette
  broche ? ». Les coordonnées ne servent qu'à l'affichage.
- Quand on déplace un composant, ses fils restent accrochés : l'éditeur n'a qu'à redessiner.
- Chaque type de composant est décrit **une seule fois** dans la bibliothèque (broches, paramètres,
  ligne SPICE). Ajouter un composant ne demande aucune ligne de code.
- La sonde est directe : un clic sur un fil donne son nœud.

## 2. Structure d'un fichier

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

| Clé | Contenu |
| --- | --- |
| `version` | `2`. On l'augmente à chaque changement incompatible. |
| `title` | Facultatif. Sert d'en-tête de la netlist (`* Circuit RC`). |
| `components` | Les composants posés, y compris masses et étiquettes. |
| `junctions` | Les points où des fils se rejoignent hors d'une broche (un « T »). |
| `wires` | Les fils. |
| `texts` | Facultatif. Le texte libre, décoratif (section 4). |
| `parameters` | Facultatif. Les paramètres du schéma, utilisés par les valeurs écrites comme formule (section 4, #612). |

L'**analyse** n'est pas dans le schéma : elle est envoyée à côté (section 6).

**Clés inconnues** : une clé que le format ne connaît pas (dans le schéma, un composant, une
jonction, un fil ou un texte) est **ignorée**, sans erreur. C'est voulu : un fichier enregistré par une
version plus récente de l'éditeur (avec des métadonnées d'affichage en plus) s'ouvre quand même.
Seules les extrémités de fil et les cibles d'erreur refusent les clés en trop, car c'est ce qui
garantit qu'elles n'ont qu'une seule forme.

### Fichier enregistré par l'éditeur

Le fichier `.psice` que l'éditeur enregistre et ouvre (boutons Enregistrer et Ouvrir, ou
double-clic dans l'explorateur Windows, #414) met le schéma ci-dessus dans une **enveloppe**. C'est
du JSON, malgré l'extension. Les fichiers plus anciens, enregistrés en `.psice.json` (ou `.json`),
ont exactement le même contenu et s'ouvrent toujours :

```json
{
  "format": "psice-schematic",
  "version": 1,
  "doc": { "version": 2, "title": "Circuit RC", "components": [ ... ], ... }
}
```

| Clé | Contenu |
| --- | --- |
| `format` | Toujours `"psice-schematic"`. Sinon : « format inconnu ». |
| `version` | Version de l'**enveloppe**, `1` (à ne pas confondre avec la `version` du schéma, `2`). Sinon : « version … non prise en charge ». |
| `doc` | Le schéma (structure ci-dessus). Chaque fil doit avoir `points` (une liste, vide si le fil est droit). |

Un schéma « nu » (`{"version": 2, ...}`) est donc refusé à l'ouverture. Le code est dans
`frontend/src/store/fileFormat.ts` (`serializeDoc`, `parseDoc`). Pour générer un fichier à ouvrir
dans l'application, le skill [`creer-circuit`](../.claude/skills/creer-circuit/SKILL.md) fournit
un générateur Python qui vérifie le schéma avec le backend et écrit l'enveloppe.

## 3. Composants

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

| Champ | Règle |
| --- | --- |
| `id` | Identifiant interne, unique et stable, généré par l'éditeur (`c1`, `c2`…). Jamais affiché. |
| `type` | Un type de la bibliothèque (`resistor`, `capacitor`, `voltage_source`, `ground`, `label`…). |
| `name` | Nom affiché, unique, qui **commence par le préfixe** du type (`R1`, `Rcharge`), sauf pour un **sous-circuit** (préfixe `X`, les amplis-op) : nom libre, `U1` comme dans LTspice, écrit `XU1` dans la netlist (#417). **Absent** pour `ground` et `label`. |
| `position` | En unités de grille (entiers). L'axe y va vers le bas. |
| `rotation` | `0`, `90`, `180` ou `270`, sens horaire ; en diagonale `45`, `135`, `225` ou `315` (voir ci-dessous). |
| `mirror` | `true` ou `false`. |
| `params` | Valeurs **telles que l'utilisateur les tape** : `"10k"`, `"1u"`, `"5m"`. **Méga s'écrit `Meg`** (`M` = milli). |
| `name_offset` | Facultatif. Position du nom (ou du nom de nœud d'une étiquette) **placée à la main**. Absent : placement automatique. |
| `value_offset` | Facultatif. Position de la valeur placée à la main. Absent : placement automatique. |

**Miroir et rotation** : le miroir est horizontal (`x → −x`) et s'applique **avant** la rotation.
L'éditeur et l'import `.asc` utilisent la même règle.

**Rotation en diagonale** (`45`, `135`, `225`, `315`, #163) : la position d'une broche doit rester
sur la grille pour qu'un fil s'y accroche. Pour une broche `(x, y)` (rotation 0, unités de grille) :

1. miroir d'abord (`x → −x`), puis rotation horaire (axe y vers le bas). En diagonale, on
   n'utilise **pas** `cos` / `sin` (en flottants, un 0 exact sort comme ±2·10⁻¹⁶ et deviendrait
   ±1 à l'arrondi) : on calcule d'abord les **entiers** `s = x + y` et `d = x − y`, puis :

   | Rotation | `x'` | `y'` |
   |---|---|---|
   | 45 | `d / √2` | `s / √2` |
   | 135 | `−s / √2` | `d / √2` |
   | 225 | `−d / √2` | `−s / √2` |
   | 315 | `s / √2` | `−d / √2` |

   (c'est la rotation horaire `x' = x·cos θ − y·sin θ`, `y' = x·sin θ + y·cos θ`, écrite
   exactement) ;
2. en diagonale, **chaque coordonnée est arrondie en s'éloignant de zéro**
   (`signe(v) · ⌈|v|⌉`, et `0` reste `0`), pas à l'entier le plus proche ; les quarts de tour
   restent exacts ;
3. puis translation à `position`.

| Rotation | Broche `(0, −2)` | Broche `(0, 2)` |
|---|---|---|
| 0 | (0, −2) | (0, 2) |
| 45 | (2, −2) | (−2, 2) |
| 90 | (2, 0) | (−2, 0) |
| 135 | (2, 2) | (−2, −2) |

Les pattes s'allongent un peu, le corps du symbole tient toujours entre les broches. Avec des
broches entières, `s` et `d` sont entiers : `0` donne exactement `0`, et `k/√2` (k ≠ 0) n'est
jamais entier, donc `⌈|v|⌉` ne tombe jamais sur un cas limite. Python et TypeScript arrondissent
donc pareil. Exemple : `(2, 2)` à 135° donne `(−4/√2, 0)`, soit `(−3, 0)`.
L'import `.asc` ne produit que des quarts de tour. La netlist n'utilise pas les positions (les
fils sont liés par `comp` + `pin`).

**Position des textes d'un composant** (`name_offset`, `value_offset`) : `{ "x": 1.5, "y": -0.5 }`,
en unités de grille (**nombres décimaux**, l'éditeur aimante sur une demi-case). C'est la position
du **centre** du texte par rapport au composant, dans le **repère du composant**, avant miroir et
rotation : un texte déplacé à la main tourne avec son composant et reste du même côté, mais il est
toujours dessiné à l'horizontale. « Replacer les textes automatiquement » supprime le champ. La
netlist ignore ces deux champs.

**Paramètres par défaut** : dès qu'un composant est placé, l'éditeur écrit **tous** les `default`
de la bibliothèque dans `params`. Le fichier est donc toujours complet, et `MISSING_PARAM` ne se
déclenche que si l'utilisateur vide un champ.

### Composants spéciaux

| `type` | Broche | Rôle | Ligne SPICE |
| --- | --- | --- | --- |
| `ground` | `1` | Relie son nœud à la masse : le nœud s'appelle `0`. | aucune |
| `label` | `1` | Donne un nom au nœud : `params.net = "out"`. `params.direction` (`auto` par défaut dans la bibliothèque, `none`, `input`, `output`, `bidir`) ne change que le dessin ; absent d'un ancien fichier, il vaut `none`. `params.ic` (facultatif) fixe la tension initiale en `.tran`. | aucune |

Ces deux types n'ont **pas** de `name` : on peut poser autant de masses qu'on veut, et le nom d'une
étiquette est uniquement dans `params.net` (pas de doublon).

Un nom d'étiquette ne contient que des lettres, des chiffres, `_`, `+` et `-` (`out`, `v+`, `-15`,
`5V`). Il n'est pas fait seulement de chiffres et ne ressemble pas à un nom automatique (`n1`,
`n2`…). SPICE ignore la casse : `Out` et `out`
désignent le même nœud.

## 4. Fils, jonctions et texte libre

### Les extrémités

Chaque fil a deux extrémités, `from` et `to`. Une extrémité est **l'une** de ces trois formes :

| Forme | Exemple | Sens |
| --- | --- | --- |
| Broche | `{ "comp": "c1", "pin": "+" }` | Accrochée à la broche `+` du composant `c1`. |
| Jonction | `{ "junction": "j1" }` | Accrochée à la jonction `j1`. |
| Bout libre | `{ "x": 6, "y": 2 }` | Accrochée à rien (fil laissé en l'air). |

```json
{ "id": "w1", "from": { "comp": "c1", "pin": "+" }, "to": { "comp": "c2", "pin": "1" } }
{ "id": "w7", "from": { "comp": "c3", "pin": "1" }, "to": { "junction": "j1" },
  "points": [ { "x": 6, "y": 4 } ] }
```

- **`points`** (facultatif) : uniquement les **coudes** intermédiaires, pour le dessin. Les deux
  extrémités sont déduites de la broche, de la jonction ou des coordonnées du bout libre.
  La netlist ignore `points`.
- Plusieurs fils peuvent arriver sur la même broche : pas besoin de jonction dans ce cas.
- **Bout libre** : accepté (le fichier se sauvegarde), mais la netlist renvoie l'avertissement
  `WIRE_DANGLING`. Un fil n'a d'effet sur les connexions que par ses extrémités accrochées.
- Le fil **en train d'être tracé** (souris encore enfoncée) reste dans l'état de l'éditeur : il
  n'apparaît pas dans le schéma.

### Les jonctions

```json
{ "id": "j1", "position": { "x": 6, "y": 2 } }
```

**Fil lâché au milieu d'un autre fil** : l'éditeur **coupe** ce fil en deux et crée une jonction à
cet endroit. Trois fils arrivent alors sur la jonction. Le backend ne voit donc jamais de
« fil sur fil » : tout reste explicite.

Une jonction reliée à moins de 2 fils ne sert à rien : avertissement `JUNCTION_DANGLING`.

### Les paramètres et les valeurs écrites comme formule (#612)

```json
"parameters": [
  { "name": "Rbase", "value": "1k" },
  { "name": "Rhaut", "value": "2*Rbase" }
]
```

Un paramètre est une valeur nommée du schéma. Une valeur de composant écrite **entre accolades**
est une formule de ces paramètres : `"resistance": "{2*Rbase}"`. Changer `Rbase` change alors
tous les composants qui l'utilisent, et un balayage `.step` sur un seul composant reste possible.

- `name` : lettres, chiffres et `_`, en commençant par une lettre ou `_`. La casse ne compte pas
  (`Rbase` et `RBASE` sont le même paramètre, comme dans ngspice), un nom n'est donné qu'une
  fois, et il ne peut pas être celui d'une fonction ou d'une constante des formules (`sin`, `pi`,
  `time`…).
- Au plus 200 paramètres, et 100 000 caractères par nom ou valeur, comme dans l'éditeur (#765).
- `value` : une valeur comme dans un champ (`1k`, `4.7u`), ou une formule des autres paramètres,
  avec ou sans accolades (`2*Rbase`, `{2*Rbase}`). L'ordre de la liste ne compte pas, mais deux
  paramètres ne peuvent pas dépendre l'un de l'autre (une boucle).
- Une formule (dans un paramètre ou entre les accolades d'une valeur) est vérifiée comme celle
  d'une source à formule, sauf qu'elle se calcule **avant** la simulation : ni `v()`, ni `i()`,
  ni `time`, et pas `u()`, `u2()`, `uramp()`, `pi` ni `temper`, que ngspice refuse dans un
  `.param` (vérifié avec ngspice 47). La formule d'une source à formule peut lire les paramètres
  (`Gain*v(in)`).
- Les accolades ne servent qu'aux composants écrits dans la netlist : pas à la tension initiale
  d'une étiquette. Psice calcule aussi chaque formule (`backend/app/netlist/formula.py`), pour la
  vérifier comme un nombre : résultat impossible, valeur nulle ou négative, `MILLI_SUFFIX`, source
  trop rapide pour le pas (#765). C'est ngspice qui calcule la valeur simulée ; la netlist ajoute
  les parenthèses dont il a besoin (`2*-a^2` devient `{2*(-a^2)}`, sinon il donne un résultat faux).

Netlist : une ligne `.param` par paramètre, juste après l'en-tête (`.param Rbase=1k`,
`.param Rhaut={2*Rbase}`), et la valeur telle quelle sur la ligne du composant, espaces retirés
(`R1 in out {2*Rbase}`).

### Le texte libre

```json
{ "id": "t1", "position": { "x": 2, "y": -4 }, "content": "Entrée\n10 V" }
```

Du texte **purement décoratif** posé sur le schéma (titre, note, « entrée », « sortie »…).
`position` est le coin haut gauche du texte, sur la grille (entiers). `content` est le texte tel
que tapé, retours à la ligne compris, 2000 caractères au plus. La netlist **ignore** la liste
`texts` : aucun nœud, aucune ligne SPICE, aucun diagnostic, quel que soit le contenu.

Mise en forme (#376), tous les champs sont facultatifs et ont une valeur par défaut :

| Champ | Valeurs | Par défaut |
|---|---|---|
| `size` | `"small"`, `"normal"`, `"large"`, `"title"`, ou un nombre de `0.3` à `5` : la hauteur des lettres en unités de grille (#591) | `"normal"` |
| `bold`, `italic` | `true` / `false` | `false` |
| `align` | `"left"`, `"center"`, `"right"` (alignement des lignes entre elles) | `"left"` |
| `color` | `"default"`, `"red"`, `"blue"`, `"green"`, `"gray"` | `"default"` |
| `frame` | `true` : une bordure autour du texte, sans fond | `false` |
| `rotation` | `0`, `90`, `180` ou `270` (degrés, sens **antihoraire**) | `0` |
| `vertical` | sens de lecture d'un texte vertical : `"up"` (de bas en haut) ou `"down"` (de haut en bas) (#591) | `"up"` |
| `mirror` | `true` : retourné de gauche à droite, avant la rotation | `false` |

La couleur est un **nom** de la palette, pas un code hexadécimal : l'éditeur choisit la nuance
selon le thème clair ou sombre. Le texte tourne autour de `position` et reste **toujours
lisible** (#518) : `180` et `270` ne changent que le côté où le bloc s'étend depuis `position`, les
lettres ne sont jamais à l'envers. À `90` et `270`, le texte se lit de bas en haut, ou de haut en
bas avec `vertical: "down"` ; à `0` et `180`, `vertical` est ignoré. `mirror` fait comme pour
un composant (`x → −x` avant la rotation) : le bloc s'étend de l'autre côté de `position` et ses
lignes paraissent alignées dans l'autre sens, mais `align` garde sa valeur, les lettres ne sont
pas retournées et le sens de lecture ne change pas.

Le sens antihoraire diffère de celui des composants (horaire) : c'est voulu, pour qu'un ancien
fichier avec `rotation: 90` s'ouvre à l'identique (le format n'a pas de numéro de version qui
permettrait de convertir). L'éditeur fait tourner un texte dans le sens horaire avec `R`, comme un
composant, et fait la conversion lui-même.

`version` reste `2` : un ancien fichier s'ouvre tel quel. Une ancienne version de Psice qui ouvre
un fichier récent ignore ce qu'elle ne connaît pas (`mirror`, une `rotation` de `180` ou `270`, ou
toute la mise en forme avant #376) : le texte s'affiche droit, seule la mise en forme est perdue.
Seul l'ancien backend, appelé directement (API ou serveur MCP), **refuse** un texte avec
`rotation: 180` ou `270` : avant #518, seuls `0` et `90` existaient. De même, avant #591, une
`size` en nombre est refusée par l'ancien backend et affichée en taille normale par l'ancien
éditeur ; `vertical` est ignoré.

```json
{ "id": "t2", "position": { "x": 0, "y": -8 }, "content": "Filtre RC", "size": "title", "bold": true, "frame": true }
```

## 5. Bibliothèque

Un fichier JSON par type, par exemple `library/resistor.json`. Elle est servie à l'éditeur par
`GET /api/library` : **les noms et positions des broches ne sont définis qu'à un seul endroit.**

```json
{
  "type": "resistor",
  "label": "Résistance",
  "prefix": "R",
  "pins": [
    { "name": "1", "x": 0, "y": -2 },
    { "name": "2", "x": 0, "y": 2 }
  ],
  "params": [
    { "name": "resistance", "label": "Résistance", "unit": "Ω", "default": "1k" }
  ],
  "spice": "{name} {pin:1} {pin:2} {resistance}"
}
```

- `pins` : nom et position de chaque broche à la rotation 0, relative à `position`.
- `params` : chaque paramètre a un `name`, un `label` (français), une `unit`, un `default` et un
  `kind` :
  - `value` (par défaut) : un nombre SPICE (`"1k"`) ; le `default` est vérifié au chargement ;
  - `text` : du texte libre (le nom d'une étiquette) ;
  - `choice` : une valeur parmi `options`, chacune avec sa `value` (enregistrée) et son `label`
    (affiché), par exemple `{ "value": "pulse", "label": "Impulsion" }`.
  - `points` : les couples (temps, valeur) d'une source PWL (#616), écrits comme dans LTspice :
    nombres SPICE séparés par des espaces, des virgules ou des retours à la ligne, temps en
    secondes (`"0 0 1m 5 2m 5"` : rampe de 0 à 5 en 1 ms, puis palier). Les temps commencent à 0
    ou plus et croissent strictement.
  - `expression` : la formule d'une source B de ngspice (#614), par exemple `"2*v(in)"` ou
    `"1m*sin(2*pi*50*time)"`. Elle lit la tension d'un nœud nommé par une étiquette (`v(in)`,
    `v(in, out)` pour la différence), le courant d'une source de tension (`i(V1)`) et le temps
    (`time`).
- **Pas de champ `symbol`** : le dessin du symbole est dans l'éditeur
  (`frontend/src/store/library.ts`, liste de formes simples `line`, `rect`, `circle`, `arc`, `text`
  en unités de grille, à la rotation 0), avec le groupe de la palette. Le backend ne fournit que
  ce qui sert à la netlist et aux propriétés ; un nouveau type de composant demande donc aussi son
  symbole côté éditeur.
- `spice` : le modèle de ligne. `{name}` = nom du composant, `{pin:X}` = nœud de la broche X,
  `{param}` = valeur d'un paramètre.
- `models` (facultatif, interne au backend) : le **texte** des modèles SPICE, par nom : une ligne
  `.model` (suites en `+` permises) ou un bloc `.subckt` … `.ends`. Par exemple
  `{ "D1N4148": ".model D1N4148 D(Is=2.52n Rs=0.568 N=1.752)" }`. Jamais de `.include` : le
  runner l'interdit (aucune lecture de fichier), décidé dans la PR #131 (issue #133). Le
  chargeur refuse toute autre directive (`.include`, `.lib`, `.control`…).
  Le texte ne contient que des caractères ASCII imprimables et des retours à la ligne ; un bloc
  `.subckt` n'a qu'un seul `.ends`, sur sa dernière ligne. Chaque option du paramètre `model`
  doit avoir son texte, et un même nom de modèle ne peut pas avoir deux textes différents.

La réponse de `GET /api/library` ne contient que `type`, `label`, `prefix`, `pins` et `params`
(`LibraryComponent`) : `spice`, `waveforms` et `models` restent dans le backend.

### Fichiers de modèles (#416)

Un **fichier de modèles** ajoute des choix à la liste `model` d'un type qui en a déjà une
(`diode`, `zener`, `led`, `opamp`, `opamp_real`, `npn`, `pnp`, `nmos`, `pmos`), sans nouveau type ni
nouveau symbole. Il est en général écrit par Claude à partir d'une fiche technique (skill
`.claude/skills/ajouter-modele/`).

```json
{
  "type": "opamp_real",
  "models": [
    {
      "value": "NJM4565",
      "label": "NJM4565 (JRC)",
      "text": ".subckt NJM4565 inp inn out vp vn\n...\n.ends NJM4565",
      "source": "https://… (modèle du fabricant)"
    }
  ]
}
```

- Deux dossiers sont lus au démarrage (`app.netlist.library.get_library`) :
  - `backend/app/netlist/library/models/` : livrés avec l'application. Un fichier invalide
    empêche le démarrage, comme un fichier de la bibliothèque ;
  - `%APPDATA%\Psice\models\` (ou `PSICE_MODELS_DIR`, vide = aucun) : ceux de l'utilisateur, sans
    rebuild. Un fichier invalide est **ignoré en entier** et noté dans le journal ; les autres
    sont ajoutés.
- Chaque modèle passe les règles de `models` ci-dessus (`check_model`), plus celles du moteur
  (éléments et types de `.model` de la liste blanche de `app/engines/runner.py`). Son nom
  (`value`, qui commence par une lettre) ne doit être pris par aucun modèle de la bibliothèque.
- Il doit avoir **la même forme** que le modèle par défaut du type : même type SPICE pour un
  `.model` (`NPN`, `D`, `NMOS`…), même nombre de broches pour un `.subckt` (5 pour l'ampli-op
  réel, dans l'ordre `+ - out V+ V-`).
- `label` : 80 caractères au plus. `source` : facultatif, d'où vient le modèle.
- Le contrat ne change pas : le nouveau choix apparaît dans `options` de `GET /api/library`, et
  l'éditeur l'affiche comme les autres. Un schéma qui utilise un modèle absent reçoit
  `BAD_VALUE`.
- Vérifier un fichier : `uv run python scripts/check_models.py <fichier>` (dans `backend/`).
- `scripts/export_library.py` et les tests ignorent le dossier de l'utilisateur.

### Noms des broches

| Composants | Broches |
| --- | --- |
| Résistance, condensateur, bobine | `1`, `2` |
| Sources de tension et de courant | `+`, `-` |
| Diodes (signal, redressement, Zener, LED) | `A` (anode), `K` (cathode) |
| Ampli-op idéal | `+`, `-`, `out` |
| Ampli-op réel | `+`, `-`, `out`, `V+`, `V-` |
| Transistor bipolaire (NPN, PNP) | `C`, `B`, `E` |
| MOSFET canal N | `D`, `G`, `S` |
| Masse, étiquette | `1` |

### Sources

Une source a une **forme d'onde**, utilisée pour `.op`, `.tran` et `.dc` :

```json
{
  "type": "voltage_source",
  "prefix": "V",
  "pins": [ { "name": "+", "x": 0, "y": -2 }, { "name": "-", "x": 0, "y": 2 } ],
  "spice": "{name} {pin:+} {pin:-} {waveform}",
  "waveforms": {
    "dc":    "DC {dc}",
    "pulse": "PULSE({v1} {v2} {delay} {rise} {fall} {width} {period})",
    "sin":   "SIN({offset} {amplitude} {frequency} {sin_delay} {damping} {phase})"
  }
}
```

Dans le schéma : `"params": { "waveform": "pulse", "v1": "0", "v2": "5", ... }`.
La valeur de `waveform` s'écrit en **minuscules** (`dc`, `pulse`, `sin`, `pwl`). Une source `pwl` (#616) a un seul paramètre, `points` (de type `points`) :
`"params": { "waveform": "pwl", "points": "0 0 1m 5" }` donne `PWL(0 0 1m 5)` ; les nombres sont
réécrits par le backend (`0,0 1ms 5V` devient `0 0 1m 5`), seuls des nombres atteignent la netlist.
Des points faux donnent `BAD_VALUE` avec un `variant` `points_value`, `points_odd`,
`points_negative`, `points_order` ou `points_too_many`.

Dans la bibliothèque, chaque paramètre d'une source indique les formes d'onde qui l'utilisent,
pour que l'éditeur n'affiche que les champs utiles :

```json
{ "name": "delay", "label": "Retard", "unit": "s", "default": "0", "waveforms": ["pulse"] }
{ "name": "sin_delay", "label": "Retard", "unit": "s", "default": "0", "waveforms": ["sin"] }
```

Le chargeur vérifie que cette liste correspond exactement aux `{…}` des modèles de `waveforms`.

Un paramètre `"optional": true` (seulement de type `value`, défaut `""`) peut rester vide, ce qui
veut dire « aucun » : pas de `MISSING_PARAM`. C'est la tension initiale d'une étiquette (`ic`,
#653) : en analyse `.tran`, les étiquettes qui en ont une donnent une ligne
`.ic v(nœud)=valeur` juste avant `.tran`, sans `uic` (le point de repos est calculé avec ces
nœuds tenus, puis ils sont relâchés à t = 0). Deux valeurs différentes sur un nœud donnent
l'erreur `INITIAL_VOLTAGE` (`variant: "conflict"`) ; hors `.tran`, l'avertissement
`INITIAL_VOLTAGE` (`variant: "not_tran"`).

La **source de courant** (`current_source`, préfixe `I`) a les mêmes broches `+` / `-` et les mêmes
formes d'onde. Attention au sens SPICE : un courant positif circule **dans la source** de `+` vers
`-`, donc il **sort** par la broche `-` dans le circuit. La flèche du symbole va de `+` vers `-`.

Il n'y a **pas** d'amplitude AC sur la source : pour une analyse `.ac`, c'est l'analyse qui désigne
la source d'entrée (`input_source_id`), et le backend ajoute `AC 1` à **cette** source seulement :

```
V1 in 0 DC 0 AC 1
```

C'est plus simple pour l'étudiant (il choisit la source dans la fenêtre d'analyse), et un oubli ne
peut plus casser le diagramme de Bode.

## 6. Analyses

L'analyse est envoyée **à côté** du schéma : `SimulationRequest = { schematic, analysis }`.
Les valeurs sont des **nombres en unités SI** (secondes, hertz, volts).

`POST /api/netlist` et `POST /api/simulate` reçoivent tous les deux ce même objet
`{ schematic, analysis }` : la netlist contient donc déjà sa ligne d'analyse.

| `kind` | Champs | Exemple | Ligne SPICE |
| --- | --- | --- | --- |
| `op` | aucun | `{"kind": "op"}` | `.op` |
| `tran` | `stop_time`, `start_time` (facultatif, #654), `points` (facultatif, entier), `max_step` (facultatif) | `{"kind": "tran", "stop_time": 0.01, "points": 500}` | `.tran 20u 10m 0 20u` |
| `ac` | `input_source_id`, `start_frequency`, `stop_frequency`, `points_per_decade` (**20 par défaut**) | `{"kind": "ac", "input_source_id": "c1", "start_frequency": 10, "stop_frequency": 1e5, "points_per_decade": 100}` | `.ac dec 100 10 100k` |
| `dc` | `source_id`, `start`, `stop`, `step` | `{"kind": "dc", "source_id": "c1", "start": 0, "stop": 10, "step": 1}` | `.dc V1 0 10 1` |
| `tf` | `input_source_id`, puis **soit** `output_pin` (et `output_ref_pin` facultatif), **soit** `output_source_id` (#609) | `{"kind": "tf", "input_source_id": "c1", "output_pin": {"comp": "c3", "pin": "1"}}` | `.tf v(out) V1` |
| `noise` | `input_source_id`, `output_pin`, `output_ref_pin` (facultatif), `start_frequency`, `stop_frequency`, `points_per_decade` (**20 par défaut**) (#610) | `{"kind": "noise", "input_source_id": "c1", "output_pin": {"comp": "c3", "pin": "1"}, "start_frequency": 10, "stop_frequency": 1e5}` | `.noise v(out) V1 dec 20 10 100k` |

- Les sources sont désignées par leur **id** : le nom SPICE est retrouvé à la traduction, donc
  renommer la source ne casse rien.
- **Ligne `.tran`** (décidé avec Antoine). En SPICE, c'est `.tran tstep tstop [tstart [tmax]]` : le
  1er argument est le pas d'**affichage**, le vrai pas maximum est le **4e**. Donc :
  - sans `points` ni `max_step` : `.tran {stop_time / 1000} {stop_time}` (environ 1000 points,
    assez pour les courbes) ;
  - sinon, avec le pas maximal `pas` = le plus petit de `stop_time / points` et `max_step` :
    `.tran {pas} {stop_time} 0 {pas}`.

  **`start_time`** (#654) est le `tstart` de SPICE : ngspice simule depuis 0 mais ne garde que
  les temps de `start_time` à `stop_time`. Toutes les règles ci-dessus comptent alors sur la
  partie gardée, `stop_time - start_time` (`TranAnalysis.recorded_time()`) : pas par défaut,
  `points`, estimations de points et de mémoire. Exemple :
  `{"stop_time": 0.0505, "start_time": 0.05, "points": 1000}` → `.tran 500n 50.5m 50m 500n`.
  `start_time ≥ stop_time` donne `BAD_VALUE` (`variant: "tran_start"`, `start`, `stop`).

  **`points` = au moins N points** (#334, choisi en équipe) : ngspice a un pas adaptatif, il peut
  en donner plus (autour des fronts, par exemple 508 pour 500 demandés), jamais moins. C'est le
  réglage proposé à l'étudiant ; `max_step` reste un réglage avancé facultatif. Au-delà de
  200 000 points, un avertissement (pas un refus, #409) se calcule avec ce minimum
  (`minimum_points()` dans `checks.py`).

### Fonction de transfert (`.tf`, #609)

Gain petits signaux autour du point de fonctionnement, résistance vue par la source d'entrée et
résistance de sortie. La sortie est **soit** la tension du nœud d'une broche (`output_pin`, une cible
`{comp, pin}` comme celles des erreurs ; avec `output_ref_pin`, la tension entre les deux
nœuds : `.tf v(out,ref) V1`), **soit** le courant d'une source de tension
(`output_source_id` : `.tf i(V2) V1`). Donner les deux, ou aucun, est refusé à la validation
(422). Une broche plutôt qu'un nom de nœud : l'éditeur connaît les broches, alors que les noms
automatiques (`n1`, `n2`…) ne sont faits que par le backend et changent avec le schéma
(relecture de #729). Une broche sur la masse en référence revient à ne pas en donner.

Le résultat (`SimulationResult.analysis = "tf"`) n'a ni `axis` ni `traces`, mais un objet
`transfer` :

```json
"transfer": {
  "gain": 0.5, "gain_unit": "V/V",
  "input_resistance": 2000, "output_resistance": 500,
  "output": "v(out)", "input_source": "V1"
}
```

`gain_unit` vaut `V/V` (tension → tension), `A/A` (courant → courant), `Ω` (source de courant
→ tension) ou `S` (source de tension → courant). Réglages impossibles : `TF_INVALID`
(section 8). Pas encore de `.step` avec une `.tf` (`TF_INVALID`, `variant: "step"`).

### Analyse de bruit (`.noise`, #610)

Densité de bruit à la sortie (le nœud de la broche `output_pin`, ou entre les nœuds de
`output_pin` et `output_ref_pin`, désignés par une broche comme pour la `.tf`) et
ramenée à l'entrée, sur un balayage en fréquence par décade comme le `.ac`. Le résultat
(`SimulationResult.analysis = "noise"`) a un `axis` en fréquence, pas de `traces`, et un objet
`noise` :

```json
"noise": {
  "output_spectrum": [4.07e-9, …], "input_spectrum": [8.14e-9, …], "input_unit": "V/√Hz",
  "output_total": 1.29e-6, "input_total": 2.57e-6, "input_total_unit": "V",
  "output": "v(out)", "input_source": "V1"
}
```

`output_spectrum` est en V/√Hz ; `input_spectrum` en V/√Hz, ou en A/√Hz si l'entrée est une
source de courant ; les totaux sont intégrés sur le balayage (V, ou A). Réglages impossibles
(source, nœud, `start_frequency ≥ stop_frequency`, `.step`) : `NOISE_INVALID` (section 8).

### Balayage d'un paramètre (`.step`, #608, #611)

`SimulationRequest` a un champ facultatif `step` : l'analyse est lancée une fois par valeur
(100 valeurs au plus, limite du moteur `engines/sweep.py`), et le résultat contient une série de
traces par valeur.

```json
"step": {
  "target": "component",
  "component_id": "c2",
  "values": { "kind": "list", "values": [1000, 2200, 4700] }
}
```

| Champ | Contenu |
| --- | --- |
| `target` | `component` : la valeur principale du composant `component_id` (résistance, capacité, inductance, ou la valeur continue d'une source) ; `temperature` : la température du circuit, en °C (`component_id` absent). Une requête où `target` et `component_id` ne vont pas ensemble est refusée (422) |
| `values.kind` = `list` | `values` : les valeurs, dans l'ordre |
| `values.kind` = `linear` | `start`, `stop`, `step` (> 0), les deux bouts compris |
| `values.kind` = `decade` / `octave` | `start`, `stop` (> 0), `points` par décade / par octave |

Dans `SimulationResult` :

- `sweep` : ce qui a été balayé, pour nommer chaque courbe : `target`, `component_id`, `name`
  (`R1`, ou `temp`) et `unit` (`Ω`, `F`, `H`, `V`, `A` ou `°C`) ;
- `steps` : une entrée par valeur, dans l'ordre : `value`, son propre `axis` (les instants
  d'une `.tran` changent d'une valeur à l'autre) et ses `traces` ;
- `axis` et `traces` restent ceux de la **première** valeur : un client qui ne connaît pas
  `steps` affiche au moins une courbe juste.

**Tout ou rien** : si la simulation échoue pour une seule valeur (ngspice ne converge pas…),
tout le balayage échoue, comme une simulation simple : `errors` contient l'erreur (une seule
fois si elle revient pour plusieurs valeurs), `steps` est vide, `axis` vaut `null` et `traces`
est vide. Une réponse n'a donc jamais à la fois des `errors` et des courbes.

Sans `step`, `sweep` est `null` et `steps` est vide : rien ne change pour les analyses simples.
Pendant un balayage, `SimulationProgress` donne aussi `step` (la valeur en cours, à partir de 1)
et `step_count` (le nombre de valeurs) : le moteur les remplit (#727) et
`POST /api/simulate/stream` les transmet à l'éditeur (#608).

## 7. Traduction en netlist

1. **Vérifier** le schéma (section 8) et collecter **toutes** les erreurs. S'il y en a, on s'arrête.
2. **Regrouper les broches en nœuds** : chaque fil fusionne ses extrémités accrochées
   (structure « union-find »). Une jonction est une extrémité comme une autre.
3. **Nommer les nœuds**, dans cet ordre de priorité :
   1. un nœud qui touche une masse s'appelle `0` ;
   2. un nœud qui touche une étiquette prend son nom. Un nom que ngspice lirait comme un calcul ou
      un nombre (`v+`, `-15`, `5V`) devient dans la netlist un nom sûr et unique (`v_p`, `n_m15`,
      `n_5V`, puis `v_p_2`… s'il est déjà pris par un nœud, un composant ou un paramètre), aussi
      dans les formules (#741, `backend/app/netlist/node_names.py`). Lui seul change : `nets`, les
      courbes et les messages redonnent le nom de l'étiquette ;
   3. les autres s'appellent `n1`, `n2`… dans l'ordre où on les rencontre en parcourant les
      composants (ordre de la liste), puis leurs broches (ordre de la bibliothèque).
4. **Écrire l'en-tête** : `* ` suivi du `title` du schéma (ou `* Psice` s'il n'y en a pas),
   puis une ligne `.param` par paramètre du schéma (section 4, #612).
5. **Écrire une ligne par composant** (sauf masses et étiquettes), en remplissant le modèle `spice`.
   `{name}` est le **nom SPICE** : le `name` du composant, précédé de `X` pour un sous-circuit
   (préfixe `X`) dont le nom ne commence pas déjà par `X`, **sans tenir compte de la casse**
   (`U1` → `XU1`, `X1` et `x1` restent tels quels, #417). Comme SPICE ignore la casse, les noms
   sont comparés en majuscules : `U1` et `u1` donnent le même élément (`XU1` / `Xu1`), tout comme
   `U1` et `XU1` (`DUPLICATE_NAME`).
   `NetlistResult.components` relie ce nom SPICE à l'id du composant : c'est par lui que les
   résultats de ngspice (`xu1`) retrouvent le composant, quel que soit son nom affiché.
6. **Écrire les modèles** (`models`) dont le nom apparaît sur ces lignes, une seule fois chacun.
7. **Écrire la ligne d'analyse**, puis `.end`.

## 8. Erreurs et avertissements

### Format

```json
{
  "code": "DUPLICATE_NAME",
  "message": "Deux composants s'appellent R1.",
  "targets": [ { "comp": "c2" }, { "comp": "c5" } ],
  "params": { "variant": "same", "name": "R1" }
}
```

| Champ | Règle |
| --- | --- |
| `code` | Valeur d'une **liste fermée** (ci-dessous). En Pydantic un `Literal`, donc une union de chaînes en TypeScript. Stable : c'est ce que les tests vérifient. |
| `message` | En français, pour l'étudiant, avec le nom du composant. Peut changer. |
| `targets` | Les éléments à surligner. **Peut être vide** (`NO_GROUND` n'a rien à montrer). |
| `params` | Valeurs structurées facultatives (chaînes ou nombres) permettant au frontend de traduire `code` sans parser `message`. |

Une cible est l'une de ces formes :

| Cible | Exemple |
| --- | --- |
| Composant | `{ "comp": "c2" }` |
| Broche | `{ "comp": "c2", "pin": "2" }` |
| Fil | `{ "wire": "w3" }` |
| Jonction | `{ "junction": "j1" }` |
| Nœud | `{ "net": "n3" }` |

La cible **nœud** sert surtout aux erreurs de ngspice, qui ne connaît que les noms de nœuds SPICE.
L'éditeur retrouve les fils à surligner grâce à `nets` (section 9).

Le même format (nom `Diagnostic`, déjà utilisé par `SimulationResult`) sert aux erreurs de ngspice,
produites par `engines/` (Antoine) dans `SimulationResult.errors`.

### Codes de la netlist

| Code | Type | Exemple de message | Cibles |
| --- | --- | --- | --- |
| `NO_GROUND` | erreur | « Le circuit n'a pas de masse. » | aucune |
| `PIN_NOT_CONNECTED` | erreur | « La broche 2 de R1 n'est reliée à rien. » | la broche |
| `MISSING_NAME` | erreur | « Un composant « Résistance » n'a pas de nom. » | le composant |
| `DUPLICATE_ID` | erreur | « Deux éléments ont le même identifiant c2. » (composants, jonctions et fils partagent les mêmes ids) | les éléments |
| `DUPLICATE_NAME` | erreur | « Plusieurs composants s'appellent R1. » (masses et étiquettes non concernées). Deux noms différents qui donnent le même nom SPICE (`U1` et `XU1`) : « U1 et XU1 donnent le même nom XU1 dans la netlist : renomme l'un des deux. » | les composants |
| `BAD_PREFIX` | erreur | « C1 n'est pas un nom valide pour « Résistance » : il doit commencer par R et ne contenir que des lettres, des chiffres et _. » Pour un ampli-op (nom libre) : « 1U n'est pas un nom valide pour « Ampli-op idéal » : il doit commencer par une lettre et ne contenir que des lettres, des chiffres et _ (par ex. U1). » | le composant |
| `BAD_VALUE` | erreur | « R1 : « 1kk » n'est pas une valeur valide pour « Résistance ». » (pour un choix : « … n'est pas un choix possible. »). Une valeur entre accolades (#612) : les `variant` `expression_*` de la formule d'une source B, par ex. « R1 : « Rbase » n'est pas connu dans une formule. » (paramètre inconnu), `expression_probe_value` pour un `v()` ou `i()`, et `expression_result` pour un calcul impossible (`1/0`). Une valeur nulle ou négative de R, C, L, de la fréquence d'un sinus, d'une Zener idéale ou d'un transformateur, écrite en nombre ou en formule : `variant: "positive"` (#765). Une durée négative d'une impulsion (montée, descente, durée haute, période) : `variant: "negative"`. Une impulsion plus longue que sa période, dans une `.tran` qui dure plus d'une période : **avertissement** `variant: "pulse_period"` (`duration`, `period`), car ngspice la coupe à la fin de la période. Une montée ou une descente de 0 dure un pas de calcul dans ngspice : une impulsion aussi longue que sa période est donc signalée aussi. Après la simulation, **avertissement** sur la formule d'une source B sortie de son domaine (`backend/app/netlist/behavioral.py`, #765) : `variant: "expression_huge"` si elle dépasse 1e15 V ou A (`number` : « 1e32 V » pour une division par zéro), `expression_domain` à côté d'un `NO_CONVERGENCE` si elle utilise une fonction qui peut en être la cause (`name` : « ln ») | le composant |
| `BAD_PARAMETER` | erreur | Un paramètre du schéma (#612), `params.parameter` le nomme : nom invalide (`variant: "name"`), nom d'une fonction, d'une constante ou d'un mot de ngspice comme `dc`, `ac`, `var`, `limit` (`reserved`, liste dans `RESERVED_NAMES`), nom déjà pris (`duplicate`), valeur qui n'est pas une formule possible (`expression_*`, comme `BAD_VALUE`), ou paramètres qui dépendent les uns des autres (`cycle`, `params.cycle` : « A → B → A »). Ex. : « Paramètre « 2x » : un nom s'écrit avec des lettres, des chiffres et _, en commençant par une lettre ou _. » | aucune |
| `MISSING_PARAM` | erreur | « R1 : « Résistance » n'est pas renseigné. » | le composant |
| `UNKNOWN_TYPE` | erreur | « Le type « triode » n'existe pas dans la bibliothèque. » | le composant |
| `UNKNOWN_ENDPOINT` | erreur | « Le fil w3 est accroché à un composant ou une broche qui n'existe pas. » (ou « … à une jonction qui n'existe pas. ») | le fil |
| `LABEL_CONFLICT` | erreur | « Le nœud porte plusieurs noms : in et out. » | les étiquettes |
| `LABEL_ON_GROUND` | erreur | « L'étiquette out est reliée à la masse. » | l'étiquette |
| `BAD_LABEL_NAME` | erreur | « « a b » n'est pas un nom de nœud valide : lettres, chiffres, _, + et -, mais pas seulement des chiffres, ni n1, n2… (réservés aux noms automatiques). » | l'étiquette |
| `AC_SOURCE_NOT_FOUND` | erreur | « La source d'entrée de l'analyse AC n'existe pas ou n'est pas une source. » | aucune |
| `DC_SOURCE_NOT_FOUND` | erreur | « La source balayée n'existe pas ou n'est pas une source. » | aucune |
| `NOISE_INVALID` | erreur | Réglage impossible d'une analyse de bruit `.noise` (#610), `params.variant` dit lequel : source d'entrée absente ou qui n'est pas une source (`input_source`), broche de sortie ou de référence qui n'existe pas (`output_pin`), sortie sur la masse (`ground`), référence sur le même nœud que la sortie (`same_net`), fréquence de début pas plus basse que celle de fin (`range`, `params.start` / `stop` en Hz), `.noise` avec un `.step` (`step`). | la source, si elle existe |
| `TF_INVALID` | erreur | Réglage impossible d'une fonction de transfert `.tf` (#609), `params.variant` dit lequel : source d'entrée absente ou qui n'est pas une source (`input_source`), sortie en courant qui n'est pas une source de tension (`output_source`), broche de sortie ou de référence qui n'existe pas (`output_pin`), sortie sur la masse (`ground`), référence sur le même nœud que la sortie (`same_net`), `.tf` avec un `.step` (`step`). Ex. : « La broche de sortie ou de référence n'existe plus : choisis-la à nouveau dans la fenêtre d'analyse. » | la source, si elle existe |
| `STEP_INVALID` | erreur | Balayage `.step` impossible (#608) : composant balayé introuvable (`component_not_found`), composant sans valeur à balayer comme une diode (`not_steppable` : « D1 n'a pas de valeur à balayer : choisis une résistance, un condensateur, une bobine ou une source continue. »), composant qui est déjà la source d'une analyse `.dc` (`dc_source` : toutes les courbes seraient identiques), plus de 100 valeurs (`too_many_values`), valeur nulle ou négative pour R, C ou L (`not_positive`), bornes impossibles (`bad_values`). `params.variant` dit lequel | le composant, s'il existe |
| `WIRE_DANGLING` | avertissement | « Le fil w4 a un bout qui n'est relié à rien. » | le fil |
| `JUNCTION_DANGLING` | avertissement | « La jonction j1 est reliée à moins de 2 fils. » | la jonction |
| `MILLI_SUFFIX` | avertissement | « R1 : « 1M » se lit « milli » en SPICE. Pour « méga », écris « 1Meg ». » Aussi pour un nombre d'une formule, ou d'un paramètre du schéma (`params.parameter` le nomme) | le composant ; aucune pour un paramètre |
| `SHORTED_COMPONENT` | avertissement | « R1 est court-circuité : toutes ses broches sont reliées au même nœud (n3), il n'a aucun effet. » | le composant et le nœud |
| `TRAN_STEP_TOO_LARGE` | avertissement | « V1 (sinusoïde de 1 kHz) : un point toutes les 100 µs, la courbe sera mal dessinée. Demande au moins 2 000 points. » (`.tran` seulement : pas plus grand que 1/20 de la période d'une sinusoïde, ou que 1/10 de la durée haute ou basse d'une impulsion) | la source |
| `INITIAL_VOLTAGE` | erreur ou avertissement | erreur : « Le nœud out a plusieurs tensions initiales (5, 3) : garde-en une. » (`variant: "conflict"`, `net`, `values`) ; avertissement : la tension initiale d'une étiquette hors `.tran` est ignorée (`variant: "not_tran"`, `net`) | les étiquettes |
| `LED_OVERCURRENT` | avertissement | « La LED D1 reçoit 120 mA : elle grillerait (max ~30 mA). Ajoute une résistance en série. » | la LED |
| `LED_REVERSE_VOLTAGE` | avertissement | « La LED D1 est soumise à 9 V en inverse : elle grillerait (max ~5 V). » | la LED |

Une broche non reliée est une **erreur** (et non un avertissement) pour une raison
**pédagogique** : pour un débutant, c'est presque toujours un oubli de câblage. ngspice, lui,
simulerait sans problème une résistance avec une patte en l'air ; ce qui le fait échouer, c'est un
nœud sans chemin DC vers la masse (`SINGULAR_MATRIX`, ci-dessous). Un composant posé mais pas encore
câblé donne donc une erreur `PIN_NOT_CONNECTED` par broche.

### Codes de la simulation (ngspice, Antoine)

| Code | Cas | Cibles |
| --- | --- | --- |
| `SINGULAR_MATRIX` | Nœud flottant, sans chemin DC vers la masse (par exemple derrière un condensateur seul) | le nœud |
| `VOLTAGE_SOURCE_LOOP` | Boucle de sources de tension (ou source en parallèle avec une bobine) | les sources, les bobines |
| `NO_CONVERGENCE` | `timestep too small`, échec du « gmin / source stepping » | le composant si ngspice le nomme, sinon aucune |
| `SIMULATION_TIMEOUT` | Simulation encore en cours après 1 h (délai de secours ; le Stop de l'éditeur arrête ngspice avant), processus arrêté | aucune |
| `SIMULATION_FAILED` | Tout le reste ; le message brut de ngspice est ajouté à la fin du message | aucune |

**Import d'un fichier `.asc`** (`POST /api/import/asc`, réponse `ImportResult`) :

| Code | Type | Quand | Cible |
| --- | --- | --- | --- |
| `IMPORT_UNREADABLE` | erreur | Fichier illisible (pas un `.asc`, trop gros, ligne incomplète) : pas de schéma | aucune |
| `IMPORT_SKIPPED` | avertissement | Une partie du fichier est laissée de côté (symbole hors périmètre, orientation inconnue…) | aucune |
| `IMPORT_CHANGED` | avertissement | Une partie est adaptée (nœud renommé, modèle remplacé, analyse ignorée…) | aucune |

L'import est **partiel** : un composant inconnu ne bloque pas le reste du schéma.

Chaque message d'import a un `params.variant` qui dit de quel cas il s'agit (`renamed_prefix`,
`unknown_symbol`, `not_asc`…), plus les valeurs du message (`name`, `new_name`, `line`…) : le
frontend s'en sert pour le traduire (`frontend/src/i18n/diagnostics.ts`). La liste des cas est
dans `backend/tests/test_api_import.py` ; un nouveau message s'ajoute aux deux endroits.

**Installation d'un fichier de modèles** (`POST /api/models`, réponse `ModelFileResult`, #472) :

| Code | Type | Quand | Cible |
| --- | --- | --- | --- |
| `MODEL_FILE_INVALID` | erreur | Fichier refusé : pas un fichier de modèles valide, type inconnu ou sans liste « Modèle », nom de modèle déjà pris, modèle qui ne remplace pas celui du type, pas de dossier de modèles utilisateur. Rien n'est écrit | aucune |

Le fichier accepté est écrit dans le dossier de modèles de l'utilisateur
(`%APPDATA%\Psice\models\`, ou `PSICE_MODELS_DIR`) sous le nom choisi, nettoyé ; un fichier du
même nom y est **remplacé** (mise à jour d'un modèle : le nouveau fichier est vérifié sans
l'ancien). La bibliothèque est relue : le prochain `GET /api/library` contient les nouveaux
modèles, sans redémarrer.

Les tableaux forment **une seule liste fermée** de codes.

### Règles

- On **collecte toutes les erreurs** avant de répondre (pas seulement la première).
- Circuit faux = HTTP **200** avec `errors` non vide. JSON mal formé = **422** (Pydantic).
  Bug du serveur = **500**.

## 9. Réponse du backend (`NetlistResult`)

```json
{
  "netlist": "* Circuit RC\nV1 in 0 PULSE(0 5 0 1n 1n 10m 20m)\nR1 in out 1k\nC1 out 0 1u\n.tran 10u 5m 0 10u\n.end\n",
  "nets": { "in": ["w1", "w5"], "out": ["w2", "w6"], "0": ["w3", "w4"] },
  "components": { "V1": "c1", "R1": "c2", "C1": "c3" },
  "errors": [],
  "warnings": []
}
```

- `netlist` : directement exécutable par ngspice. Chaîne vide `""` s'il y a des erreurs.
- `nets` : nœud → fils qui le forment. Clic sur un fil → tension du nœud (`v(out)`).
- `components` : nom SPICE → id. Clic sur un composant → son courant.

### Progression d'une simulation (`POST /api/simulate/stream`, #548)

Pour afficher l'avancement d'une longue simulation, cette route renvoie un flux NDJSON
(`application/x-ndjson`) : 0 ou plusieurs lignes `{"type": "progress", "progress": {...}}`, puis
exactement une ligne `{"type": "result", "result": SimulationResult}`. `SimulationProgress` a
quatre champs facultatifs : `fraction` (0 à 1), `value` et `target` (valeur atteinte et valeur
finale de l'axe, en SI) et leur `unit` (`s`, `Hz`, `V`, `A`). Le moteur calcule `fraction`, ce
qui couvre aussi un balayage décroissant ou logarithmique sans logique dans l'éditeur.

Choix : NDJSON plutôt que SSE (lisible ligne par ligne avec `fetch`, et `EventSource` ne fait
pas de `POST`) ; flux plutôt que polling (pas de table de tâches dans le backend, l'arrêt reste
la fermeture de la connexion, #241). `POST /api/simulate` ne change pas. Exemple et détails :
page « API du backend » du site.

## 10. Décisions d'architecture

Décisions d'architecture retenues pour la version 2.

| Question | Décision |
| --- | --- |
| Format exact du champ `symbol` de la bibliothèque. | Pas de champ `symbol` dans le backend : les symboles sont dessinés par l'éditeur (`frontend/src/store/library.ts`, Noé), voir la section 5. |
| Courant dans une résistance ou un condensateur : `.save @r1[i]` ou source de 0 V en série ? | `.save @r1[i]` (et `@c1[i]`, `@d1[id]`, `@i1[current]`), sans source ajoutée : la netlist reste celle de l'étudiant (`engines/runner.py`, Antoine). |
| Signe du courant d'une source : SPICE donne `i(v1) < 0` quand elle fournit du courant. On l'inverse à l'affichage ? | Le backend renvoie la valeur de SPICE, sans changer le signe. L'éditeur écrit « V1 fournit 5 mA » dans le tableau du `.op` et dessine une flèche dans le sens réel du courant (#290). |
| Courants des broches d'un transistor. | Courant **entrant** dans la broche : la valeur de ngspice, sauf pour un MOSFET `PMOS`, que ngspice donne avec le signe opposé et que `engines/parser.py` inverse (#781). La somme des courants d'un transistor vaut 0. Une trace par broche nommée `i(Q1:C)`, `i(Q1:B)`, `i(Q1:E)`, avec le champ `pin` de `Trace` (#360, accord d'Antoine et Noémi). Pas de courant de broche en `.ac` pour l'instant. Partie moteur : #289. |

Les exemples complets (ce que je reçois, ce que je renvoie) sont dans
[`exemples-netlist.md`](exemples-netlist.md).
