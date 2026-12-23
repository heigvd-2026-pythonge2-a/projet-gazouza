---
name: creer-circuit
description: Crée un fichier de schéma Psice (.psice) prêt à ouvrir dans l'application (bouton Ouvrir), à partir d'une description de circuit (« un ampli à transistor », « un filtre RC », « une dizaine de composants »). Utiliser dès qu'on demande de générer, dessiner ou fabriquer un circuit ou un fichier de schéma à ouvrir dans Psice.
---

# Créer un circuit à ouvrir dans Psice

Ne pas explorer le code : tout ce qu'il faut est ici. Écrire un petit script Python qui utilise
`circuit.py` (dans ce dossier), le lancer, et donner le chemin du fichier à l'utilisateur.

## Étapes

1. Concevoir le circuit (valeurs réalistes, une masse, une source) et choisir la méthode :
   - **plus d'une dizaine de composants : `c.place`** (voir « Gros circuit » ci-dessous). On
     écrit seulement la netlist (composant → nœud de chaque broche), sans coordonnées ni fils ;
   - petit circuit à dessiner proprement : `c.add` + `c.wire`, placés à la main (voir
     « Placement »).
2. Écrire le script dans le dossier scratchpad de la session (pas dans le dépôt), en partant de
   [`exemple_ampli.py`](exemple_ampli.py) :

   ```python
   import sys

   sys.path.insert(0, r"<racine du dépôt>/.claude/skills/creer-circuit")
   from circuit import Circuit

   c = Circuit("Filtre RC")
   v1 = c.add(
       "voltage_source", 0, 4, name="V1", waveform="sin", amplitude="1", frequency="1k"
   )
   r1 = c.add("resistor", 4, 0, rotation=90, name="R1", resistance="1k")
   c1 = c.add("capacitor", 8, 4, name="C1", capacitance="100n")
   gnd = c.add("ground", 0, 8)
   c.wire(
       v1["+"], r1["2"]
   )  # un coude est ajouté tout seul si les broches ne sont pas alignées
   c.wire(r1["1"], c1["1"])
   c.wire(v1["-"], gnd["1"])
   c.wire(c1["2"], c.add("ground", 8, 8)["1"])
   c.save(r"C:/Users/<utilisateur>/Documents/filtre-rc.psice")
   ```

3. Le lancer depuis la racine du dépôt (Windows : `PYTHONIOENCODING=utf-8` pour les accents
   dans Git Bash) :

   ```bash
   PYTHONIOENCODING=utf-8 uv run --project backend python <script.py>
   ```

   `save` vérifie le schéma avec le backend (contrat + générateur de netlist), affiche la netlist
   et **refuse d'écrire** si le schéma a une erreur : corriger et relancer.
4. Écrire le fichier **hors du dépôt** (par ex. `Documents\`), pour que git ne le voie pas, et
   donner son chemin complet à l'utilisateur : il l'ouvre avec le bouton Ouvrir de Psice.
   Proposer l'analyse à lancer (le fichier ne contient pas l'analyse).

## Gros circuit : `c.place`

```python
c = Circuit("Ampli 2 étages")  # Circuit(titre, columns=8) : composants par rangée
c.place("voltage_source", {"+": "vcc", "-": "0"}, waveform="dc", dc="12")
c.place("voltage_source", {"+": "in", "-": "0"}, waveform="sin", amplitude="10m", frequency="1k")
c.new_row()  # une rangée par bloc fonctionnel, pour un schéma lisible
c.place("capacitor", {"1": "in", "2": "b1"}, capacitance="10u")
c.place("npn", {"C": "c1", "B": "b1", "E": "e1"})
c.place("opamp", {"-": "vinv", "+": "0", "out": "out"})
...
c.save(r"C:/Users/<utilisateur>/Documents/ampli.psice")
```

- Une broche par entrée du dictionnaire, toutes obligatoires. Nœud `"0"` = masse, tout autre
  nom = étiquette (même nom = même nœud). `place` met le composant sur la grille suivante, tire
  un bout de fil depuis chaque broche et y pose l'étiquette ou la masse.
- Le schéma obtenu est un « tableau de blocs » relié par étiquettes : juste et lisible, mais
  pas dessiné comme un schéma de manuel.

## Noms (vérifiés tout de suite par `circuit.py`)

- **Nom de composant** : laisser `name` vide, `circuit.py` prend le suivant libre (`R1`, `R2`…).
  Si on le donne, il commence par le préfixe SPICE du type : `R` résistance, `C`, `L`, `V`, `I`,
  `D` pour **diode, zener et led** (pas `LED1`), `Q` npn/pnp, `M` nmos/pmos, `S` interrupteur et
  bouton, `E` `G` `F` `H` sources commandées, `B` sources à formule. Un **ampli-op** a un nom libre, **`U1`** comme
  dans LTspice (nom par défaut) : la netlist écrit `XU1`, donc `U1` et `XU1` ne peuvent pas
  exister ensemble. Pareil pour un **transformateur** : **`T1`** par défaut, `XT1` dans la
  netlist.
- **Nom de nœud** (`net` d'une étiquette) : lettres, chiffres, `_`, `+` et `-`, avec au moins une
  lettre ou un chiffre, mais pas que des chiffres : `out`, `v+`, `v-`, `-15` et `5V` sont bons,
  `+` et `15` sont refusés. **Jamais `n1`, `n2`…** (réservés aux nœuds automatiques), ni `gnd`,
  `time`, `frequency`, `temper`, `alli` (réservés par le simulateur, majuscules ou non). Pour la
  masse : le nœud `"0"` dans `c.place`, ou un composant `ground`.

## Ce que fait `circuit.py` pour toi

- `c.add(type, x, y, rotation=0, mirror=False, name=..., **params)` : ids `c1`, `c2`… ; les
  paramètres absents prennent la valeur par défaut de la bibliothèque ; un type, une broche,
  un paramètre ou un nom invalide lève une erreur qui dit quoi mettre.
- `part["broche"]` : une extrémité de fil. `part.pin_at("broche")` : sa position sur la grille.
- `c.junction(x, y)` : un point en T (trois fils ou plus qui se rejoignent hors d'une broche).
- `c.wire(a, b, *coudes)` : un fil ; les coudes `(x, y)` ne servent qu'au dessin.
- `c.save(chemin)` : écrit l'enveloppe que l'éditeur attend :
  `{"format": "psice-schematic", "version": 1, "doc": <schéma version 2>}`. Un schéma « nu »
  (`{"version": 2, ...}`) est refusé par l'éditeur : « version 2 non prise en charge ».

## Composants (bibliothèque)

Broches à rotation 0, en unités de grille par rapport à `position` ; y vers le bas.

| Type | Broches | Paramètres (défaut) |
|---|---|---|
| `resistor` | `1` (0,−2), `2` (0,2) | `resistance` (1k) |
| `capacitor` | `1` (0,−2), `2` (0,2) | `capacitance` (1u) |
| `inductor` | `1` (0,−2), `2` (0,2) | `inductance` (1m) |
| `voltage_source` | `+` (0,−2), `-` (0,2) | `waveform` : `dc` (`dc`), `pulse` (`v1`, `v2`, `delay`, `rise`, `fall`, `width`, `period`), `sin` (`offset`, `amplitude`, `frequency`, `sin_delay`, `damping`, `phase`), `pwl` (`points` : paires « temps valeur », `0 0 1m 5`) |
| `current_source` | `+` (0,−2), `-` (0,2) | comme `voltage_source`, avec `dc`, `i1`, `i2` en ampères |
| `diode` | `A` (0,−2), `K` (0,2) | `model` (D_SIGNAL) |
| `zener` | `A` (0,−2), `K` (0,2) | `model` (D_Z5V1) |
| `zener_ideal` | `A` (0,−2), `K` (0,2) | `vz` (5.1, tension Zener en V) |
| `led` | `A` (0,−2), `K` (0,2) | `model` (D_LED_RED) |
| `npn` | `C` (1,−2), `B` (−2,0), `E` (1,2) | `model` (Q_NPN_GP) |
| `pnp` | `C` (1,2), `B` (−2,0), `E` (1,−2) | `model` (Q_PNP_GP) |
| `nmos` | `D` (1,−2), `G` (−2,0), `S` (1,2) | `model` (M_NMOS_GP) |
| `pmos` | `D` (1,2), `G` (−2,0), `S` (1,−2) | `model` (M_PMOS_GP) |
| `opamp` | `+` (−2,1), `-` (−2,−1), `out` (2,0) | `model` (OA_IDEAL) |
| `opamp_real` | idem + `V+` (0,−2), `V-` (0,2) | `model` (OA_GENERIC) |
| `vcvs` (E), `ccvs` (H) | `+` (0,−2), `-` (0,2), `c+` (−2,−1), `c-` (−2,1) | `gain` (10) ; `transresistance` (1k) pour `ccvs` |
| `vccs` (G), `cccs` (F) | idem | `transconductance` (1m) pour `vccs` ; `gain` (10) pour `cccs` |
| `behavioral_voltage`, `behavioral_current` (B) | `+` (0,−2), `-` (0,2) | `expression` : formule (`2*v(in)`, `1m*sin(2*pi*50*time)`) ; `v(nœud)` lit un nœud nommé par une étiquette |
| `transformer` | `P1` (−2,−2), `P2` (−2,2), `S1` (2,−2), `S2` (2,2) | `ratio` (10, primaire/secondaire), `inductance` (10, primaire, en H) |
| `switch`, `push_button` | `1` (0,−2), `2` (0,2) | `state` (SW_OPEN ou SW_CLOSED) |
| `ground` | `1` (0,0) | — |
| `label` | `1` (0,0) | `net` (nom du nœud), `direction` (auto), `ic` (tension initiale en `.tran`, vide par défaut) |

Les noms de broches s'écrivent avec un tiret simple (`-`). La liste fait foi dans
`backend/app/netlist/library/` ; `circuit.py` la lit directement, il est donc toujours à jour.
Valeurs : texte avec suffixes SPICE (`4.7k`, `10u`, `100n`, `10m`).

## Placement

- Rotation dans le sens horaire, miroir horizontal appliqué avant :
  à `90`, la broche (0,−2) passe en (2,0) et (0,2) en (−2,0) (composant horizontal, broche 1 à
  droite) ; à `270`, l'inverse. Les diagonales (45…) ne sont pas gérées par `circuit.py`.
- Espacer les composants de 4 à 6 unités ; deux broches de composants différents ne doivent pas
  tomber au même point sans fil entre elles.
- Une étiquette `label` de même `net` relie des points sans fil : pratique pour `vcc`, et pour
  nommer `in` / `out` (ce sont les noms qu'on retrouve dans les courbes).
- Chaque circuit a au moins une `ground`.

Le format complet est dans [`docs/format-schema.md`](../../../docs/format-schema.md), section 2.
