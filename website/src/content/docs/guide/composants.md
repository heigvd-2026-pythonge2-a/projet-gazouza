---
title: Composants
description: Les composants disponibles dans Psice, leurs broches et leurs paramètres.
---

Les composants de Psice sont décrits dans une **bibliothèque** : un fichier JSON par type, avec
ses broches, ses paramètres et sa ligne SPICE. Ajouter un composant ne demande donc aucune ligne
de code. Les symboles suivent la norme **CEI 60617**.

## Disponibles

| Composant                                  | Préfixe | Broches                                        | Paramètres (valeur par défaut)                                    |
| ------------------------------------------ | ------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| Résistance                                 | `R`     | `1`, `2`                                       | Résistance (`1k` Ω)                                               |
| Condensateur                               | `C`     | `1`, `2`                                       | Capacité (`1u` F)                                                 |
| Bobine                                     | `L`     | `1`, `2`                                       | Inductance (`1m` H)                                               |
| Source de tension                          | `V`     | `+`, `-`                                       | Forme d'onde (voir ci-dessous)                                    |
| Source de courant                          | `I`     | `+`, `-`                                       | Forme d'onde (voir ci-dessous)                                    |
| Source de tension commandée en tension (E) | `E`     | `+`, `-`, `c+`, `c-`                           | Gain (`10`)                                                       |
| Source de courant commandée en tension (G) | `G`     | `+`, `-`, `c+`, `c-`                           | Transconductance (`1m` S)                                         |
| Source de courant commandée en courant (F) | `F`     | `+`, `-`, `c+`, `c-`                           | Gain (`10`)                                                       |
| Source de tension commandée en courant (H) | `H`     | `+`, `-`, `c+`, `c-`                           | Transrésistance (`1k` Ω)                                          |
| Source de tension à formule (B)            | `B`     | `+`, `-`                                       | Formule de la tension (`5*sin(2*pi*50*time)`)                     |
| Source de courant à formule (B)            | `B`     | `+`, `-`                                       | Formule du courant (`1m*sin(2*pi*50*time)`)                       |
| Transformateur                             | `X`     | `P1`, `P2` (primaire), `S1`, `S2` (secondaire) | Rapport de transformation (`10`), inductance du primaire (`10` H) |
| Masse                                      | —       | `1`                                            | —                                                                 |
| Étiquette de nœud                          | —       | `1`                                            | Nom du nœud (`out`), direction, tension initiale                  |
| Interrupteur                               | `S`     | `1`, `2`                                       | État (Ouvert)                                                     |
| Bouton-poussoir                            | `S`     | `1`, `2`                                       | État (Ouvert)                                                     |
| Diode                                      | `D`     | `A` (anode), `K` (cathode)                     | Modèle (Signal)                                                   |
| Diode Zener                                | `D`     | `A`, `K`                                       | Tension Zener (5,1 V)                                             |
| Diode Zener idéale                         | `D`     | `A`, `K`                                       | Tension Zener (`5.1` V)                                           |
| LED                                        | `D`     | `A`, `K`                                       | Couleur (Rouge)                                                   |
| Ampli-op idéal                             | `X`     | `+`, `-`, `out`                                | Modèle (Idéal)                                                    |
| Ampli-op réel                              | `X`     | `+`, `-`, `out`, `V+`, `V-`                    | Modèle (Générique)                                                |
| Transistor NPN                             | `Q`     | `C`, `B`, `E`                                  | Modèle (Usage général)                                            |
| Transistor PNP                             | `Q`     | `C`, `B`, `E`                                  | Modèle (Usage général)                                            |
| MOSFET canal N                             | `M`     | `D`, `G`, `S`                                  | Modèle (Usage général)                                            |
| MOSFET canal P                             | `M`     | `D`, `G`, `S`                                  | Modèle (Usage général)                                            |

Le **préfixe** est la première lettre du nom du composant (`R1`, `Rcharge`). Tu peux renommer
un composant, mais son nom doit garder ce préfixe et rester unique. Seules exceptions, les
**amplis-op** et les **transformateurs** : leur nom est libre, `U1` ou `T1` comme dans LTspice et
les livres. Psice ajoute le `X` que SPICE exige dans la netlist (`U1` y devient `XU1`, `T1`
devient `XT1`) ; `U1` et `XU1` ne peuvent donc pas exister dans le même schéma.

### Masse

La masse relie son nœud à la **référence 0 V**. Tout circuit en a besoin. Tu peux en poser
autant que tu veux : elles sont toutes reliées entre elles.

### Étiquette de nœud

Une étiquette donne un **nom** au fil sur lequel elle est posée, par exemple `in` ou `out`. Ce
nom apparaît dans les courbes (`v(out)`). Deux étiquettes portant le même nom relient leurs fils,
même sans fil dessiné entre eux.

Un nom d'étiquette ne contient que des lettres, des chiffres, `_`, `+` et `-` : `out`, `v+`, `-15`,
`5V`… mais pas seulement des chiffres. Dans la netlist, `v+` s'écrit `v_p` (ngspice lirait une
addition) ; partout ailleurs, il garde son nom, aussi dans une formule : `v(v+)`.
Les majuscules ne comptent pas : `Out` et `out` désignent le même nœud.

#### Tension initiale

Le champ **Tension initiale** (vide par défaut) fixe la tension du nœud au début d'une simulation
temporelle (`.tran`), par exemple `5` pour un condensateur chargé à 5 V (l'autre borne à la
masse), ou `1u` pour donner à un oscillateur la petite impulsion qui le fait démarrer. Psice
calcule quand même le point de repos du circuit, avec ce nœud tenu à cette tension, puis le
laisse évoluer librement dès t = 0, comme LTspice avec `.ic`. Elle ne sert à rien dans les
autres analyses (un avertissement le rappelle). Deux étiquettes du même nœud doivent avoir la
même tension initiale, ou une seule en avoir une.

L'étiquette se dessine comme un **drapeau rose**, rempli, pour qu'on ne la prenne pas pour une
résistance (un rectangle vide). Son nom est écrit à côté de la pointe.

La **direction** (panneau Propriétés) change seulement la forme du drapeau, pas la simulation :

| Direction                | Drapeau                                                    |
| ------------------------ | ---------------------------------------------------------- |
| Automatique (par défaut) | Déduite du circuit par Psice (voir ci-dessous)             |
| Aucune                   | Rectangle                                                  |
| Entrée                   | Pointe vers la broche : le signal entre dans le circuit    |
| Sortie                   | Pointe à l'opposé de la broche : le signal sort du circuit |
| Bidirectionnelle         | Pointe des deux côtés                                      |

Le drapeau se place tout seul **du côté opposé au fil** (ou au composant) branché sur l'étiquette,
pour que son nom ne cache jamais le fil : l'étiquette tourne autour de sa broche, rien ne se
débranche. `R` fait le tour des côtés libres seulement.

En **Automatique**, Psice regarde d'où vient le signal, pas de quel côté arrive le fil. Il prend le
morceau de circuit où chaque étiquette est branchée (sans compter les autres étiquettes du même
nom) et cherche une broche qui **produit** le signal : une borne de source (tension ou courant)
qui n'est pas à la masse, ou la sortie d'un ampli-op.

- L'étiquette du morceau qui produit le signal est une **sortie**.
- Les étiquettes du même nom posées ailleurs sont des **entrées** : le signal leur arrive.
- Si plusieurs morceaux du même nom produisent le signal, leurs étiquettes sont
  **bidirectionnelles**.
- Une étiquette **seule de son nom** désigne le signal de son propre morceau : une **sortie** si
  ce morceau produit le signal (la sortie d'un filtre), une **entrée** sinon (un point du circuit
  alimenté par ailleurs). Branchée à rien ou à la masse, elle n'a **pas de direction**.
- Des étiquettes du même nom dont aucun morceau ne produit le signal n'ont **pas de direction**.

Par exemple, générateur → étiquette `in` … étiquette `in` → filtre : la première devient une
sortie, la seconde une entrée, quelle que soit la façon de dessiner. La direction se met à jour à
chaque modification du circuit. Une direction choisie à la main n'est jamais changée, et un
ancien schéma s'ouvre avec ses drapeaux d'origine.

Survoler une étiquette **allume tout son nœud**, avec les autres étiquettes du même nom.

### Bobine

Comme dans LTspice, chaque bobine a une petite **résistance série de 1 mΩ**, ajoutée par Psice
dans la netlist (elle n'apparaît ni dans le panneau Propriétés ni dans les courbes). Une bobine
branchée directement sur une source de tension simule donc : le courant y croît de V/L par
seconde (5 V sur 10 mH : 0,5 A par ms) au lieu de donner l'erreur « boucle de sources ». En
continu (`.op`), la bobine est presque un court-circuit : 5 V donnent 5000 A, comme dans
LTspice. Pour voir la rampe, utilise une source **Impulsion** qui part de 0 V.

### Transformateur

Un transformateur idéal à deux enroulements : le primaire entre `P1` et `P2`, le secondaire entre
`S1` et `S2`. Le **rapport de transformation** est le nombre de spires du primaire divisé par
celui du secondaire : avec `10`, 230 V crête au primaire donnent 23 V crête au secondaire ; avec
`0.5`, le transformateur élève la tension (460 V crête). `P1` et `S1` sont les bornes « point » :
leurs tensions sont en phase.

L'**inductance du primaire** (`10` H par défaut) fixe le petit courant qui le traverse même sans
charge (courant magnétisant : 73 mA d'amplitude sous 230 V, 50 Hz) ; celle du secondaire s'en déduit
(inductance du primaire divisée par le carré du rapport). Le couplage est parfait et, comme une
bobine, chaque enroulement a 1 mΩ en série. Le rapport et l'inductance doivent être plus grands
que 0.

Comme la source sinus démarre à 0 V, ce courant ne se centre pas sur 0 : une sonde en série le
voit varier entre 0 et 146 mA, et non entre −73 et +73 mA (sans perte, rien ne l'amortit).

Le secondaire n'est relié au primaire que par le champ magnétique, comme un vrai
transformateur : aucun fil ne fixe sa tension par rapport à la masse. La simulation passe quand
même, et ngspice garde le secondaire près de 0 V, mais ce point de départ est arbitraire.
**Relie `S2`, ou un autre point du secondaire, à la masse** pour choisir toi-même la référence de
ses tensions.

Le nom est libre (`T1`, `TR_ALIM`…) : dans la netlist, Psice écrit `XT1`, car en SPICE la lettre
`T` désigne une ligne de transmission. Comme pour un ampli-op, ngspice ne donne pas de courant
pour le transformateur lui-même : mesure le courant avec une résistance placée en série.

### Interrupteur et bouton-poussoir

**Clique** sur un interrupteur pour le fermer, clique encore pour l'ouvrir : le symbole montre la
lame posée ou levée, et l'état est enregistré avec le schéma. Un **bouton-poussoir** n'est fermé
que tant que tu gardes le clic appuyé, et se rouvre quand tu le relâches.

Le clic ne sélectionne pas le composant et ne le déplace pas. Pour le déplacer, fais-le glisser ;
pour ses propriétés (dont l'**État**), fais un clic droit ou entoure-le d'une sélection par zone.

Si tu as déjà lancé un **point de fonctionnement** (`.op`), changer l'état relance la simulation :
les tensions et courants affichés suivent l'interrupteur. Ouvert, il vaut 1 GΩ plutôt qu'une vraie
coupure, pour qu'un nœud laissé « en l'air » ne donne pas d'erreur.

### Sources commandées

Une source commandée donne une tension ou un courant **proportionnel** à une autre grandeur du
circuit : c'est ce qu'on dessine pour un schéma équivalent (modèle petit signal d'un transistor,
ampli-op idéal, buffer). La sortie est entre `+` et `-`, la commande arrive sur `c+` et `c-`.

Elles sont dans le groupe **Sources commandées** de la palette, sous les noms courts **Source E**,
**Source G**, **Source F** et **Source H** (le nom complet s'affiche au survol), dessinées en
losange. Comme pour les sources indépendantes, un trait dans le sens des broches marque une sortie
en tension (E, H), un trait en travers et une flèche une sortie en courant (G, F). Côté commande, E et G ont deux
broches marquées `+` et `-`, F et H un fil avec une flèche, qui indique le sens du courant de
commande.

| Source | Commandée par                                     | Sortie                     |
| ------ | ------------------------------------------------- | -------------------------- |
| **E**  | la tension entre `c+` et `c-`                     | tension = gain × v(c+, c-) |
| **G**  | la tension entre `c+` et `c-`                     | courant = g × v(c+, c-)    |
| **F**  | le courant qui entre par `c+` et ressort par `c-` | courant = gain × i         |
| **H**  | le courant qui entre par `c+` et ressort par `c-` | tension = r × i            |

- Pour **E** et **G**, les broches de commande ne tirent aucun courant, comme un voltmètre :
  branche-les en parallèle sur la tension à suivre.
- Pour **F** et **H**, les broches de commande sont un fil (0 V entre elles), comme un
  ampèremètre : place-les **en série** dans la branche dont le courant commande la source.
- Le courant de sortie de **G** et **F** suit le sens de la [source de courant](#formes-donde-des-sources) :
  positif, il circule **dans la source** de `+` vers `-`. Avec la sortie `+` sur une résistance
  de charge et `-` à la masse, la tension de charge est donc négative ; inverse `+` et `-` pour
  l'avoir positive.

### Sources à formule

Une source à formule (la source `B` de SPICE) donne une tension ou un courant calculé par une
**formule**, recalculée à chaque instant : `2*v(in)` donne le double de la tension du nœud `in`,
`v(in)^2` son carré, `1m*sin(2*pi*50*time)` un courant sinusoïdal de 1 mA à 50 Hz. Les broches et
le sens sont ceux des sources indépendantes : la tension est celle de `+` par rapport à `-`, le
courant circule dans la source de `+` vers `-`.

Elles sont dans le groupe **Sources commandées** de la palette, sous les noms courts
**Source B (V)** et **Source B (I)**. Elles ont le losange et la sortie des sources E et G (un
trait dans le sens des broches pour la tension, un trait en travers et une flèche pour le
courant), sans broches de commande : la formule lit le circuit par le nom des nœuds et des
sources. Le schéma affiche la formule à côté de la source (`V=2*v(in)`) ; un double-clic sur la
source permet de la modifier.

Ce qu'une formule peut lire :

| Écriture                                                                    | Sens                                                                                               |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `v(in)`                                                                     | la tension du nœud `in` par rapport à la masse : nomme-le avec une [étiquette](#étiquette-de-nœud) |
| `v(in, out)`                                                                | la tension entre les nœuds `in` et `out`                                                           |
| `i(V1)`                                                                     | le courant qui traverse la source de tension `V1`, de `+` vers `-` dans la source                  |
| `time`, `pi`                                                                | le temps de la simulation (en s) et π                                                              |
| `+ - * / ^`, `( )`                                                          | les opérations ; les nombres s'écrivent comme les valeurs (`1k`, `10u`)                            |
| `sin`, `cos`, `exp`, `ln`, `log10`, `sqrt`, `abs`, `min`, `max`, `pow`, `u` | les fonctions (`u(x)` : 1 si x > 0, sinon 0)                                                       |
| `a > b ? x : y`                                                             | une condition : `x` si `a > b`, sinon `y`                                                          |
| `temper`                                                                    | la température de la simulation (en °C), utile avec un balayage en température                     |

Les autres fonctions de ngspice sont acceptées aussi (`tan`, `atan`, `sinh`, `floor`, `ceil`,
`sgn`…).

Psice vérifie la formule avant la simulation : une formule vide, un caractère interdit, des
parenthèses qui ne vont pas par paires, un nom inconnu, un nœud sans étiquette, deux termes sans
opérateur entre eux (`v(in) i(V1)`), un opérateur sans rien après (`2*v(in)+`) ou un nombre collé à
des lettres qui ne sont pas un préfixe (`2pi` : écris `2*pi`) donnent une erreur `BAD_VALUE` sur la
source, avec la cause.

Une formule juste peut aussi ne plus avoir de résultat **pendant** la simulation. `1/(v(in)-5)`
divise par zéro quand `v(in)` vaut 5 V : ngspice continue avec une valeur énorme (`1e32 V`), et
Psice affiche un avertissement sur la source. `ln`, `log10`, `sqrt`, `acos` ou `asin` d'une valeur
interdite arrêtent la simulation, et Psice dit quelle formule peut en être la cause. ngspice
cherche la solution en partant de 0 V : la formule doit donc se calculer à cette valeur aussi.
Pour t'en protéger, borne la valeur : `1/max(v(in), 1m)`, `ln(max(v(in), 1u))` ou
`sqrt(max(v(in), 0))`. Pour un inverse, écris `1/v(in)` plutôt que `v(in)^-1` ou `pow(v(in), -1)` :
ngspice donne alors à zéro une valeur fausse mais ordinaire, que Psice ne peut pas repérer.

## Formes d'onde des sources

Une source de tension ou de courant a une **forme d'onde**. L'inspecteur n'affiche que les
paramètres de celle que tu as choisie.

| Forme d'onde              | Paramètres                                                                                                               | Usage typique                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| **Continue**              | Tension (ou courant) continue                                                                                            | Alimentation, polarisation                |
| **Impulsion**             | Valeur basse, valeur haute, retard, temps de montée, temps de descente, durée haute, période (`0` : une seule impulsion) | Échelon, signal carré, réponse indicielle |
| **Sinusoïde**             | Offset (décalage continu), amplitude, fréquence, retard, amortissement, phase                                            | Signal alternatif, redressement           |
| **Point par point (PWL)** | Liste de points « temps valeur »                                                                                         | Rampe, échelon décalé, suite de niveaux   |

Pour **Point par point**, écris les points comme dans LTspice : un temps (en secondes) puis la
valeur (en volts ou en ampères), et ainsi de suite, séparés par des espaces, des virgules ou des
retours à la ligne. Les suffixes marchent (`1m`, `10u`). Entre deux points, la valeur varie en
ligne droite ; après le dernier, elle reste constante.

Dans l'inspecteur, le champ des points prend toute la largeur et plusieurs lignes, comme le
contenu d'un texte libre : <kbd>Entrée</kbd> passe à la ligne (on peut écrire un point par
ligne), <kbd>Ctrl+Entrée</kbd> valide, <kbd>Échap</kbd> annule la saisie. Un champ vidé reprend
ses anciens points quand on le quitte.

- `0 0 1m 5` : rampe de 0 à 5 V en 1 ms, puis 5 V ;
- `0 0 1m 0 1.001m 5` : 0 V jusqu'à 1 ms, puis un échelon de 5 V (montée en 1 µs) ;
- `0 1 2m 1 2.001m 3 4m 3 4.001m -2` : une suite de niveaux 1 V, 3 V, −2 V.

Les temps commencent à 0 ou plus et doivent **croître** : deux points au même instant ne sont pas
permis (un échelon vertical), décale le second d'un temps très court. 1000 points au plus. En
point de fonctionnement (`.op`), la source vaut sa première valeur.

:::note[Analyse fréquentielle]
Il n'y a pas d'amplitude « AC » à régler sur la source. Pour une analyse `.ac`, tu choisis la
source d'entrée dans la fenêtre d'analyse, et Psice la configure automatiquement. Un oubli ne
peut donc pas casser le diagramme de Bode.
:::

:::caution[Sens du courant d'une source de courant]
Comme en SPICE, un courant positif circule **dans la source** de la broche `+` vers la broche
`-` : il **sort** donc par la broche `-` dans le circuit. La flèche du symbole va de `+` vers
`-`.
:::

## Semi-conducteurs et amplis-op

Ces composants n'ont pas de valeur à saisir : tu choisis leur **modèle** dans le panneau
Propriétés. Chaque modèle est un jeu de paramètres SPICE (`.model` ou `.subckt`) stocké dans la
bibliothèque et ajouté automatiquement à la netlist. Les premiers modèles de chaque liste
sont génériques ; les suivants sont des [composants réels](#modèles-de-composants-réels),
lorsqu'il y en a.

### Diodes

| Composant   | Modèles                                          | Utilisation                                                                                                   |
| ----------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Diode       | Signal (type 1N4148), Redressement (type 1N4007) | Chute d'environ 0,6 à 0,7 V en direct                                                                         |
| Diode Zener | 3,3 V, 5,1 V, 12 V                               | Montée en inverse, elle maintient sa tension Zener                                                            |
| LED         | Rouge, Verte, Jaune, Bleue, Blanche              | Chute en direct à 15 mA : environ 1,9 V (rouge), 2,4 V (verte), 2,0 V (jaune), 3,0 V (bleue), 3,1 V (blanche) |

La **diode Zener idéale** n'a pas de liste de modèles : tu tapes sa tension Zener (`2`, `6.8`,
`24`…), comme la valeur d'une résistance. Elle suit le modèle du cours : environ 0,7 V en direct,
et en inverse sa tension Zener, à quelques dizaines de millivolts près entre 1 et 20 mA. Prends
une Zener de la liste pour voir l'effet de la résistance interne d'un vrai composant. La tension
doit être plus grande que 0.

Le courant passe de l'anode `A` vers la cathode `K`. Sur le symbole, la cathode est le côté de
la barre.

Les flèches de lumière d'une LED prennent la couleur choisie. Après une simulation, la LED
**s'allume** sur le schéma : son triangle se remplit de sa couleur, avec un halo autour, d'autant
plus fort que le courant est grand. L'échelle suit la façon dont l'œil perçoit la lumière : la LED
paraît éteinte sous 0,1 mA environ, déjà bien visible à 2 mA, et à pleine luminosité vers 20 mA.
Elle reste éteinte en inverse. Après un `.tran`, l'animation du courant fait varier la luminosité
au fil du temps : un montage clignotant clignote sur le schéma.

### Amplis-op

| Composant      | Modèle                                 | Comportement                                                        |
| -------------- | -------------------------------------- | ------------------------------------------------------------------- |
| Ampli-op idéal | Idéal (gain 10⁶, sans limite)          | Pas d'alimentation, la sortie peut prendre n'importe quelle tension |
| Ampli-op réel  | Générique (type 741 : gain 10⁵, 1 MHz) | Alimenté par `V+` et `V-`, la sortie sature avant les alimentations |

:::caution[Alimenter l'ampli-op réel]
Sur le symbole, un **+** marque la broche `V+` (en haut) et un **−** la broche `V-` (en bas),
comme dans LTspice. Elles doivent être reliées à des sources de tension (par
exemple +15 V et -15 V). Si tu en oublies une, la simulation refuse de démarrer avec l'erreur
[`PIN_NOT_CONNECTED`](/projet-gazouza/guide/erreurs/). Sa sortie sature environ 1,5 V avant les
alimentations : entre -13,5 V et +13,5 V avec ±15 V.
:::

### Transistors

| Composant      | Modèle                                 | Broches                                      |
| -------------- | -------------------------------------- | -------------------------------------------- |
| Transistor NPN | Usage général (type 2N3904)            | `C` (collecteur), `B` (base), `E` (émetteur) |
| Transistor PNP | Usage général (type 2N3906)            | `C`, `B`, `E`                                |
| MOSFET canal N | Usage général (type 2N7000, seuil 2 V) | `D` (drain), `G` (grille), `S` (source)      |
| MOSFET canal P | Usage général (type BS250, seuil −2 V) | `D`, `G`, `S` (la source en haut)            |

Le MOSFET canal P se branche **côté alimentation** : sa source va au `+`, la charge entre son
drain et la masse. Il conduit quand sa grille descend d'au moins 2 V sous sa source (grille à
0 V pour une source à 12 V), et il se bloque quand la grille remonte à la tension de la source.

## Modèles de composants réels

La liste **Modèle** propose aussi des composants réels, ceux des labos d'électronique et les plus
courants. Chaque modèle est calculé à partir des **valeurs typiques de sa fiche technique**, puis
vérifié avec ngspice : les tests de Psice simulent chaque composant et comparent le résultat à la
fiche (bande passante, vitesse de montée, saturation, gain, tension de seuil…).

Ce ne sont pas les modèles des fabricants : ceux des amplis-op sont souvent chiffrés (LTspice) ou
utilisent des éléments que le moteur refuse. Ce qu'un modèle ne reproduit pas : la limite de
courant de sortie et la plage de mode commun des amplis-op, la dérive en température.

### Amplis-op réels

| Modèle  | Fiche technique                                                  | Bande passante | Vitesse de montée | Sortie (charge 10 kΩ)        |
| ------- | ---------------------------------------------------------------- | -------------- | ----------------- | ---------------------------- |
| UA741   | [TI](https://www.ti.com/lit/ds/symlink/ua741.pdf)                | 1 MHz          | 0,5 V/µs          | à 1 V des alimentations      |
| LF356   | [TI](https://www.ti.com/lit/ds/symlink/lf356.pdf)                | 5 MHz          | 12 V/µs           | à 2 V                        |
| LT1055  | [Analog Devices](https://www.analog.com/en/products/lt1055.html) | 5 MHz          | 13 V/µs           | à 1,8 V                      |
| AD820   | [Analog Devices](https://www.analog.com/en/products/ad820.html)  | 1,8 MHz        | 3 V/µs            | rail-to-rail (à 10 mV)       |
| TL072   | [TI](https://www.ti.com/lit/ds/symlink/tl072.pdf)                | 3 MHz          | 13 V/µs           | à 1,5 V                      |
| LM358   | [TI](https://www.ti.com/lit/ds/symlink/lm358.pdf)                | 0,7 MHz        | 0,3 V/µs          | à 1,5 V de V+, descend à V-  |
| NE5532  | [TI](https://www.ti.com/lit/ds/symlink/ne5532.pdf)               | 10 MHz         | 9 V/µs            | à 2 V                        |
| OP07    | [TI](https://www.ti.com/lit/ds/symlink/op07.pdf)                 | 0,6 MHz        | 0,3 V/µs          | à 2 V                        |
| MCP6002 | [Microchip](https://www.microchip.com/en-us/product/MCP6002)     | 1 MHz          | 0,6 V/µs          | rail-to-rail, de 1,8 à 5,5 V |

### Comparateurs

Psice n'a pas encore de symbole de comparateur : les deux comparateurs des labos sont dans la
liste de l'**ampli-op réel**, avec les mêmes broches (`+`, `-`, sortie, `V+`, `V-`).

- **LT1011** ([fiche](https://www.analog.com/en/products/lt1011.html)) : sortie **à collecteur
  ouvert**, émetteur (broche GND) relié à la masse. Ajoute une **résistance de tirage** entre la
  sortie et l'alimentation, sinon la sortie ne monte pas. Sortie basse : 0,25 V à 8 mA, 0,7 V à
  50 mA ; réponse en 150 ns environ.
- **LT1018** ([fiche](https://www.analog.com/en/products/lt1018.html)) : comparateur micropuissance
  dont la sortie monte seule vers `V+`, sans résistance de tirage, et descend jusqu'à `V-`. La
  sortie haute fournit environ **250 µA** (valeur typique de la fiche, 75 µA au minimum) : si le
  montage tire plus, elle baisse, comme sur le vrai composant. Elle change d'état en quelques
  microsecondes : pour un oscillateur, garde un pas de calcul de 2 µs au plus.

### Transistors, diodes et MOSFET

| Composant         | Modèles réels                                                    | Fabricant        |
| ----------------- | ---------------------------------------------------------------- | ---------------- |
| Transistor NPN    | 2N2222A, BC547B, BC337-40, BD139, TIP31C                         | onsemi           |
| Transistor PNP    | 2N2907A, BC557B, BC327-40, BD140, TIP32C                         | onsemi           |
| Diode             | 1N4148, 1N4001, 1N4007, 1N5819 (Schottky), BAT54                 | onsemi           |
| Diode Zener (1 W) | 1N4728A (3,3 V), 1N4733A (5,1 V), 1N4742A (12 V), 1N4744A (15 V) | onsemi           |
| MOSFET canal N    | 2N7000, BS170, IRF540N, IRLZ44N                                  | onsemi, Infineon |

Les transistors bipolaires reproduisent le gain (h<sub>FE</sub>) et la tension de saturation
de la fiche, les diodes leur tension directe, les Zener leur tension au courant de test, et
les MOSFET leur tension de seuil, leur résistance à l'état passant et leur capacité d'entrée.

## Ajouter un modèle depuis une fiche technique

Pour simuler **un autre composant réel** de ton montage (un
ampli-op NJM4565 ou OPA2134, un transistor BC549C, une diode 1N4004…), tu peux ajouter son modèle
à la liste **Modèle** d'un composant qui a déjà une liste : diode, Zener, LED, ampli-op idéal ou
réel, NPN, PNP, MOSFET. Le symbole et les broches restent les mêmes ; seul le modèle SPICE change.

Un modèle s'ajoute avec un petit **fichier de modèles** (`.json`) :

```json
{
  "type": "npn",
  "models": [
    {
      "value": "BC547B",
      "label": "BC547B (usage général)",
      "text": ".model BC547B NPN(Is=1.8f Bf=400 Vaf=60 ...)",
      "source": "lien vers le modèle SPICE du fabricant"
    }
  ]
}
```

- `type` : le composant qui reçoit le modèle (`diode`, `zener`, `led`, `opamp`, `opamp_real`,
  `npn`, `pnp`, `nmos`, `pmos`) ;
- `value` : le nom du modèle, qui commence par une lettre (`D1N5819`, pas `1N5819`) et qui
  n'est pas déjà pris ;
- `label` : le texte affiché dans la liste (80 caractères au plus) ;
- `text` : le modèle SPICE, une ligne `.model` ou un bloc `.subckt` … `.ends`, en caractères
  ASCII seulement ;
- `source` (facultatif) : d'où vient le modèle, pour pouvoir le vérifier.

Un fichier peut contenir plusieurs modèles pour le même composant.

### Le faire écrire par Claude

Tu n'as pas besoin de connaître SPICE : donne à Claude la fiche technique (PDF ou lien) ou
simplement le nom du composant (« ajoute le NJM4565 »). Dans Claude Code, le skill
`ajouter-modele` du dépôt sait écrire ce fichier : il part du modèle publié par le fabricant,
remet les broches dans l'ordre de Psice et vérifie le fichier.

### L'installer

Clique sur le bouton **Ajouter un modèle** (la puce, dans le groupe Fichier de la barre
d'outils) et choisis le fichier. Psice le vérifie, le garde dans ton dossier de modèles et
recharge sa bibliothèque : le modèle apparaît tout de suite dans la liste **Modèle** du
composant, dans le panneau Propriétés. Un fichier refusé n'est pas installé, et le message dit
pourquoi. Choisir de nouveau un fichier du même nom le remplace (pour corriger un modèle).

Sans le bouton, tu peux aussi copier le fichier dans le dossier `%APPDATA%\Psice\models\`
(crée-le s'il n'existe pas ; colle ce chemin dans la barre d'adresse de l'Explorateur), puis
redémarrer Psice.

Pour vérifier un fichier avant de l'installer, dans le dossier `backend/` du dépôt :
`uv run python scripts/check_models.py mon-modele.json`. La commande dit ce qui ne va pas, à
recopier tel quel à Claude.

:::caution[Ce qui est refusé]
Pour ta sécurité, un modèle ne peut pas lire de fichier (`.include`, `.lib`) ni utiliser
d'élément que le moteur refuse (par exemple les modèles XSPICE `A`). Il doit aussi remplacer un
modèle de la même forme : un ampli-op réel attend un `.subckt` à 5 broches dans l'ordre
`+`, `-`, `out`, `V+`, `V-` ; un NPN attend un `.model … NPN`. Un fichier refusé n'est pas
installé par le bouton ; copié à la main dans le dossier, il est ignoré au démarrage (le reste
de Psice fonctionne normalement) et le modèle n'apparaît pas dans la liste.
Un schéma qui utilise un modèle absent (fichier supprimé, autre ordinateur) donne une erreur à
la simulation : le fichier de modèles doit voyager avec le schéma.
:::
