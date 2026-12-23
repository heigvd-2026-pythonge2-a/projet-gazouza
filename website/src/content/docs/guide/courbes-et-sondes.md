---
title: Courbes et sondes
description: Le visualiseur de courbes de Psice, la sonde interactive, les curseurs et les mesures.
---

Après une simulation, le panneau **Résultats** affiche les courbes. Il se place sous le schéma
(par défaut) ou à droite, et peut passer en plein écran.

À la fin de chaque simulation, le panneau prend la hauteur qu'il faut pour tout montrer : les
deux graphes du Bode avec le tableau des curseurs, tous les graphes d'un `.tran`, les densités de
bruit d'un `.noise`, ou les quelques lignes d'un `.op` ou d'un `.tf`. Il ne dépasse jamais la
place que le schéma doit garder : si tout ne tient pas, il défile. Tu peux toujours le
redimensionner à la main avec le séparateur ; ta hauteur reste jusqu'à la simulation suivante.
Le panneau garde aussi sa taille s'il est caché à la fin de la simulation (schéma en plein
écran), ou si tu le fermes ou le déplaces avant qu'il ait fini de s'ajuster.

## La sonde interactive

C'est le cœur de Psice : pas besoin de connaître le nom SPICE d'un nœud. Après une simulation,
appuie sur <kbd>P</kbd> (ou le bouton **Sonder** de la barre d'outils), puis clique :

| Tu cliques sur…                            | Psice affiche…                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| un **fil** ou un **point de jonction**     | la **tension** de son nœud par rapport à la masse, par exemple `v(out)` |
| une **étiquette** de nœud                  | la **tension** du nœud qu'elle nomme, comme un clic sur un de ses fils  |
| un **composant**                           | le **courant** qui le traverse, par exemple `i(R1)`                     |
| <kbd>Alt</kbd> + clic sur un **composant** | la **puissance** instantanée dissipée dans le composant (`p(R1)`, en W) |

Un nouveau clic sur le même nœud (fil, jonction ou étiquette) ou le même composant retire la sonde
et enlève sa courbe du graphique.

Avant de cliquer, une bulle près du pointeur dit ce que le clic ferait : la grandeur mesurée et
le nom de sa courbe (« Tension du nœud out — v(out) », « Courant dans R1 — i(R1) »), « Retirer
v(out) » si la sonde est déjà posée, ou pourquoi le clic ne donnerait rien (la masse, un élément
ajouté après la simulation…). Le nœud ou le composant visé est mis en évidence.

Chaque sonde est marquée sur le schéma avec le nom de sa courbe, dans la couleur de cette courbe
sur le graphique : un point sur le fil (ou l'étiquette) cliqué pour une tension, un anneau sur la première broche du
composant pour un courant (le sens où il est compté positif), et un losange au centre du composant pour sa puissance.

Pour une **source commandée** à quatre broches (`E`, `G`, `F` ou `H`), la simulation renvoie un
courant par broche (compté positif lorsqu'il **entre** dans la broche) : `i(F1:+)`, `i(F1:-)`,
`i(F1:c+)` et `i(F1:c-)` (de même pour `E`, `G` et `H`). Les broches `+` et `-` donnent le
courant de sortie ; les broches `c+` et `c-` donnent le courant de commande pour une source `F` ou
`H`, et `0 A` pour une source `E` ou `G` (dont l'entrée en tension est idéale). Un clic avec la
sonde sur le composant trace son courant de sortie (`i(F1:+)`), et <kbd>Alt</kbd> + clic mesure sa
puissance instantanée (`p(F1)`), comme pour un transistor.

### La puissance dans un composant

Garde <kbd>Alt</kbd> enfoncé avec l'outil sonde (le curseur devient un thermomètre) et clique sur un
composant pour sonder sa puissance instantanée `p(R1)` en watts (`v · i`, en transitoire `.tran` et
en balayage DC `.dc`, y compris pour un composant à plusieurs broches comme un transistor `p(Q1)`).
La courbe s'affiche sur un axe gradué en watts (`W`) quand un axe est libre : si des tensions et
des courants sont déjà affichés sur le même graphique, leurs deux axes sont pris et la courbe en
watts n'a pas d'axe gradué (déplace-la sur un second graphique, ou clique sur _Séparer par
grandeur_, pour afficher son axe). La colonne **Moyenne** du tableau
**Mesures** donne directement la puissance moyenne dissipée (sur toute la courbe ou entre `C1` et
`C2`). Une puissance positive suit la convention récepteur (puissance absorbée ou dissipée dans le
composant) ; un nouveau <kbd>Alt</kbd> + clic sur le composant retire la sonde, sans toucher aux
éventuelles sondes de tension ou de courant déjà posées.

### La différence de deux sondes

Pour la tension aux bornes d'un dipôle (ou la différence de deux courants), garde <kbd>Ctrl</kbd>
enfoncé et clique sur les deux points l'un après l'autre : le premier clic donne le point `+`, le
second le point `−`, et Psice trace `v(a) - v(b)`. Les deux points portent le même nom sur le
schéma, précédé de `+` et `−`. On ne soustrait que deux grandeurs du même genre (deux tensions
ou deux courants), et seulement en transitoire (`.tran`) et en balayage DC (`.dc`) : en `.ac`,
la barre d'état explique pourquoi. Un clic simple sur l'un des deux points retire la différence,
et un clic simple avant le second point abandonne le premier. Une fois le point `+` posé, la bulle
montre au survol la différence complète que donnerait le second <kbd>Ctrl</kbd> + clic.

Dès qu'au moins une sonde est posée sur le schéma, le panneau **Résultats** n'affiche sur le
graphique que les courbes sondées (pour `.tran`, `.ac` et `.dc`) et met en avant les grandeurs
sondées dans le tableau du `.op`. La légende reste utilisable à tout moment pour afficher ou
masquer d'autres courbes, et le bouton **Effacer les sondes** retire toutes les sondes d'un clic.

:::note[Le signe du courant d'une source]
En SPICE, le courant d'une source qui **fournit** de l'énergie est négatif (`i(V1) < 0` pour
une pile qui débite). Psice ne montre pas ce signe : le tableau du `.op` écrit « V1 fournit
5 mA », et sur le schéma une flèche donne le sens du courant.
:::

## Les valeurs du `.op` sur le schéma

Après une analyse `.op`, Psice écrit les résultats directement sur le schéma (la case
**Afficher toutes les valeurs** du panneau Résultats les masque) :

| Ce qui est affiché                                                | Comment le lire                                                                                                                                                                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Potentiel** d'un nœud (violet)                                  | Tension du nœud par rapport à la masse, écrite sur un de ses fils, ou à côté d'une broche pour un nœud sans fil.                                                                                |
| **Flèche de courant** (orange)                                    | Pointe de flèche sur une patte du composant, dans le **sens réel** du courant ; la valeur est donnée sans signe. Un courant nul (0 A) suit le sens de la boucle, en partant du `+` des sources. |
| **V_CE** d'un transistor bipolaire, **V_DS** d'un MOSFET (violet) | Flèche le long du transistor, du collecteur vers l'émetteur (du drain vers la source), avec la valeur.                                                                                          |

Survole un composant (ou sélectionne-le) pour voir en plus la **tension à ses bornes** : une
flèche le long du composant, de la borne la plus positive vers l'autre : elle suit la **chute de
tension**, comme en cours en Suisse. Sur une résistance, elle va dans le même sens que le courant
(convention récepteur) ; sur une source qui fournit de l'énergie, en sens contraire (convention
générateur). Pour un transistor, le survol
ajoute **V_BE** (ou **V_GS**).

Le nom de la tension met toujours la borne la plus positive en premier, pour que la valeur soit
positive : sur un transistor PNP qui conduit, le collecteur est plus bas que l'émetteur, et Psice
écrit donc **V_EC** et **V_EB**.

Case **Afficher toutes les valeurs** décochée, le schéma reste net, mais tu peux quand même lire
les valeurs d'un composant : survole-le (ou sélectionne-le) pour voir son courant, sa tension
à ses bornes et la tension des nœuds de ses broches, et survole un fil ou une broche pour voir
la tension de son nœud. Les valeurs apparaissent après un court instant de survol, pour que le
passage de la souris sur le schéma ne fasse rien clignoter. La sélection les garde affichées :
tu peux ainsi lire plusieurs composants sans tenir la souris dessus. L'image exportée ne
contient que les valeurs de la case cochée, quels que soient le survol et la sélection.

Chaque flèche et sa valeur se placent à l'endroit qui touche le moins de choses (un nom, un
fil, un autre composant, une autre valeur) : une flèche de courant peut se trouver sur l'une ou
l'autre patte du composant, et une tension de chaque côté. Sans obstacle, elles restent à leur
place habituelle, et survoler ou sélectionner un composant ne déplace pas celles qui sont déjà
affichées.

Les valeurs s'écrivent avec la virgule décimale : `4,27 mA`.

## Le tableau du `.tf`

Une fonction de transfert continue (`.tf`) ne trace pas de courbe : le panneau **Résultats**
affiche un tableau de trois valeurs, chacune avec son préfixe (`0,5 V/V`, `2 kΩ` et `500 Ω` pour
un diviseur 1k/1k) :

- le **gain** de la sortie par rapport à la source d'entrée, en `V/V` (tension en entrée et en
  sortie), `A/A` (courant en entrée et en sortie), `Ω` (courant en entrée, tension en sortie) ou
  `S` (tension en entrée, courant en sortie) ;
- la **résistance d'entrée** vue par la source d'entrée ;
- la **résistance de sortie** vue depuis la sortie.

Le bouton **Exporter CSV** au-dessus du tableau enregistre ces trois lignes.

## Lire une courbe

Le visualiseur affiche les résultats des analyses **`.tran`**, **`.ac`**, **`.dc`** et
**`.noise`**, ainsi que ceux d'un **`.op` balayé** (paramètre ou température sur plusieurs
valeurs) :

- **Légende interactive** : pour rester lisible même sur un grand circuit, la barre de légende
  n'affiche au départ que les signaux par défaut (les nœuds nommés par une étiquette, comme
  `v(in)` et `v(out)`, ou à défaut les 3 premières tensions). Chaque signal sondé sur le schéma
  s'ajoute automatiquement à la légende et y reste dans l'historique de la simulation courante
  (même une fois la sonde retirée) pour pouvoir l'afficher ou le masquer facilement, tout comme
  les équations personnalisées ; tes choix de visibilité sont conservés par nom de trace d'une
  simulation à l'autre tant que la trace existe. Double-clique sur le nom d'une trace dans la
  légende pour l'**isoler** seule sur le graphique ; un second double-clic sur la même trace
  restaure la sélection précédente. En **`.tran`** et **`.dc`**, les tensions
  utilisent l'axe gauche et les courants l'axe droit ; en **`.ac`**, les courants cochés
  partagent l'axe gauche `dB` en mode décibels, ou utilisent l'axe droit en `A` lorsque le gain
  est affiché en mode linéaire.
- **Plusieurs graphiques (`.tran`, `.dc`)** : clique sur _Ajouter un graphique_ (ou _Séparer par
  grandeur_) pour répartir tensions et courants sur plusieurs graphiques empilés avec leur propre
  axe vertical. Chaque courbe peut être déplacée d'un graphique à l'autre depuis son en-tête, et
  tout graphique ajouté peut être fermé (ses courbes reviennent sur le premier). Le zoom horizontal
  et les curseurs restent synchronisés sur tous les graphiques.
- **Diagramme de Bode, retard de groupe et Nyquist (`.ac`)** : par défaut, deux graphiques liés
  (**gain en dB ou linéaire** et **phase en degrés**) sur une **échelle de fréquence
  logarithmique**. Les boutons `dB` / `Linéaire (V/V)` basculent l'unité du gain et des curseurs
  pendant toute la session (en mode `dB`, toutes les grandeurs cochées partagent l'axe gauche ; en
  mode linéaire, les tensions utilisent l'axe gauche en `V/V` et les courants l'axe droit en `A` —
  la lecture directe en `V/V` suppose une source AC d'amplitude 1 V) ; le zoom et les curseurs
  restent synchronisés entre les deux graphiques. Deux vues complémentaires sont accessibles à côté
  de **Bode** :
  - **Retard de groupe** : trace `−dφ/dω` (en secondes) à partir de la phase déroulée sur une
    échelle de fréquence logarithmique (pour un passe-bas RC, le retard de groupe tend vers `R · C`
    en basse fréquence).
  - **Nyquist** : trace la partie imaginaire en fonction de la partie réelle dans le plan complexe,
    indique le point critique `(−1, 0)` lorsqu'il est dans la fenêtre, et affiche au survol la
    fréquence, `Re`, `Im`, le module et la phase.
- **Analyse de bruit (`.noise`)** : trace la densité spectrale du **bruit en sortie** (`V/√Hz`) et
  du **bruit ramené à l'entrée** (`V/√Hz` ou `A/√Hz` selon la source d'entrée) sur une échelle de
  fréquence logarithmique, avec les curseurs verticaux `C1`/`C2`. Lorsque les deux unités
  diffèrent, le bruit en sortie utilise l'axe gauche et le bruit ramené à l'entrée l'axe droit.
  L'axe vertical est lui aussi **logarithmique** au départ (graduations `1 nV/√Hz`, `10 nV/√Hz`,
  `100 nV/√Hz`…) : avec un vrai ampli-op ou un transistor, le bruit en 1/f aux basses fréquences
  et le plancher de bruit blanc se lisent alors sur le même graphique, au lieu d'un pic qui écrase
  le reste de la courbe contre zéro. Les boutons `Y log` / `Y linéaire` de la barre d'outils
  changent d'échelle, et l'image exportée suit l'échelle choisie. Une densité nulle n'a pas de
  place sur un axe logarithmique : la courbe s'y interrompt, mais le tableau des curseurs affiche
  toujours la vraie valeur. Le tableau **Bruit total intégré** est décrit dans la section
  [Mesures](#mesures).
- **Balayage DC (`.dc`)** : trace les tensions et courants en fonction de la valeur de la source
  balayée (`V` ou `A`) en abscisse.
- **Balayage de paramètre ou de température (`.step`)** :
  - En `.tran`, `.ac` et `.dc`, toutes les étapes du balayage sont superposées en couleurs
    distinctes (nommées par exemple `v(out) (R1 = 1 kΩ)` ou `v(out) (T = 25 °C)`). Une barre de
    pastilles au-dessus de la légende permet d'afficher ou masquer chaque valeur individuellement
    (et le bouton **Toutes** réaffiche tout le balayage).
  - En `.op` balayé sur plusieurs valeurs, le panneau trace directement chaque grandeur en fonction
    du paramètre balayé (`Ω`, `F`, `H`, `V`, `A`) ou de la température (`°C`, avec calcul de pente
    `ΔY/ΔX` entre curseurs, par ex. en `mV/°C`), au-dessus d'un tableau comparatif de toutes les
    étapes.
- **Zoom** : glisse horizontalement sur le graphe ou utilise la molette de la souris ;
  double-clique (ou clique sur _Réinitialiser le zoom_) pour revenir à la vue complète.
- **Hauteur du graphique** : glisse la poignée sous un graphique (ou sous chaque volet d'un
  diagramme de Bode) pour l'étirer ou le rétrécir ; les graduations des axes s'adaptent sans
  perdre le zoom ni les curseurs (double-clic sur la poignée pour revenir à la hauteur par défaut).
- **Curseurs** : à côté de _Masquer / Afficher les curseurs_, trois modes sont disponibles en
  `.tran` et `.dc` (**Vertical**, **Horizontal**, **Croix**) ; leurs positions sont mémorisées
  en unités physiques et suivent fidèlement le zoom :
  - **Vertical (`C1` et `C2`)** : deux curseurs verticaux déplaçables directement à la souris (ou
    via les boutons _Placer C1_ / _Placer C2_) pour lire chaque grandeur ainsi que leur écart
    (`Δt`, `1/|Δt|`, `ΔV`, `ΔI`, `ΔdB`, `Δ°`).
  - **Horizontal (`H1` et `H2`)** : deux lignes horizontales réglables en ordonnée sur toute la
    largeur du graphe avec leur valeur affichée sur l'axe (`V` à gauche, `A` à droite). Lorsque le
    graphique affiche à la fois des tensions et des courants, les menus **Axe H1** et **Axe H2**
    permettent d'associer chaque curseur à l'axe `V` ou `A` ; le tableau affiche `H1`, `H2` et
    `ΔY` (ou `—` si les deux curseurs sont sur des axes différents).
  - **Croix (`C1` et `C2`)** : chaque curseur combine une ligne verticale et une ligne horizontale
    libres en `(X, Y)` (non aimantées aux échantillons). Attrape l'intersection pour déplacer X et Y
    ensemble, ou saisis uniquement la barre verticale (X) ou horizontale (Y). Comme en mode
    horizontal, chaque curseur peut être attaché à l'axe `V` ou `A` ; le tableau indique `X`, `Y`,
    `ΔX`, `1/|Δt|` (en `.tran`), `ΔY` et la pente **`ΔY/ΔX`** (lorsque les deux curseurs partagent
    le même axe Y et que `ΔX ≠ 0`).
  - **Positionnement exact au clavier** (en mode **Vertical**) : saisis une valeur dans le champ à côté de _Placer C1_ ou
    _Placer C2_ puis appuie sur **Entrée** (la virgule décimale est acceptée ; devant une unité comme
    `5MHz`, `2MV` ou `5ms`, `M` majuscule vaut méga `10⁶` et `m` minuscule vaut milli `10⁻³`, tandis
    que sans unité comme `2.5u` ou `1meg`, les suffixes SPICE s'appliquent où `M` vaut milli et
    `meg` méga) :
    - une abscisse (`5ms`, `4,5ms`, `2.5u`, `1kHz`, `5MHz` ou un nombre sans unité) place le curseur
      exactement à cet instant ou à cette fréquence, en interpolant la valeur des courbes entre deux
      points de simulation ;
    - un niveau (`5V`, `10mA`, `-3dB`, `0,707 V/V`, `-45°`, `5nV/√Hz`) place le curseur au prochain
      passage par ce niveau sur la trace choisie dans le menu **sur : …**. Appuie de nouveau sur
      **Entrée** pour avancer au passage suivant, ou sur **Maj+Entrée** pour revenir au passage
      précédent. Après le dernier passage, **Entrée** repart du premier (et **Maj+Entrée** du
      dernier) ; le sélecteur **Tout / Montant / Descendant** filtre le sens des fronts cherchés.

## Équations de traces

En analyses **`.tran`** et **`.dc`**, le champ **Équation** sous la légende permet de tracer
des grandeurs calculées à partir des signaux simulés (à la manière de LTspice) :

- **Signaux disponibles** : tensions de nœuds (`v(in)`, `v(out)`), courants de branches
  (`i(R1)`, `i(Q1:C)`) et variable d'axe (`time` en `.tran`, nom de la source balayée en `.dc`).
  L'autocomplétion propose les signaux du résultat courant dès le début de la saisie (navigation
  au clavier avec `↑` / `↓`, insertion avec `Entrée` ou `Tab`, fermeture avec `Échap`, ou clic).
- **Opérateurs et fonctions** : `+`, `-`, `*`, `/`, `^`, parenthèses, constantes numériques avec
  suffixes SPICE/SI (`f`, `p`, `n`, `u`/`µ`, `m` pour milli, `k`, `Meg` pour méga, `G`, `T` — le
  suffixe `M` seul est refusé car ambigu ; écris `m` pour milli ou `Meg` pour méga), constantes
  `pi` et `e`, et fonctions `abs`, `sqrt`, `sin`, `cos`, `tan`, `log`, `log10`, `exp`, `min`,
  `max`. En analyse transitoire (`.tran`), deux opérateurs temporels sont également disponibles :
  - `idt(expr)` ou `idt(expr, ic)` : intégrale cumulative par rapport au temps (méthode des
    trapèzes adaptée aux pas de temps non uniformes), avec une condition initiale constante `ic`
    optionnelle (`0` par défaut) — par exemple `idt(v(out) * i(R1))` pour l'énergie en joules (`J`)
    ou `(1 / 1u) * idt(i(C1))` pour retrouver la tension d'un condensateur de `1 µF` ;
  - `ddt(expr)` : dérivée numérique par rapport au temps (différences finies adaptées aux pas non
    uniformes) — par exemple `ddt(v(out))` pour la vitesse de balayage en `V/s` ou
    `1u * ddt(v(out))` pour le courant dans un condensateur.
- **Unités et mesures** : l'unité est déduite automatiquement lorsque c'est possible (`V`, `A`,
  `W` pour `v(out) * i(R1)`, `Ω` pour `v(out) / i(R1)`, `Hz` pour `1 / time`, `V/s` et `A/s` pour
  `ddt(...)`, `V·s`, `A·s` et `J` pour `idt(...)`). Additionner ou
  soustraire des grandeurs d'unités incompatibles (`v(out) + i(R1)`) reste permis comme dans
  LTspice, avec un avertissement non bloquant et sans unité. Un même graphique n'affiche que deux
  axes verticaux gradués (gauche et droite) : si une troisième unité (`W`, `Ω`, `V/s`…) cohabite avec
  `V` et `A`, un bandeau signale l'absence d'axe gradué et tu peux déplacer la courbe sur un
  second graphique (ou cliquer sur _Séparer par grandeur_) pour afficher son axe. La courbe
  calculée s'ajoute à la légende (case à cocher et bouton `×` pour la supprimer), aux curseurs
  `C1`/`C2`, au tableau des mesures et à l'export CSV.

## Mesures

Sous le graphique (analyses **`.tran`** et **`.dc`**), un tableau calcule automatiquement les
mesures sur chaque courbe affichée, sur **Toute la courbe** ou **Entre C1 et C2** :

| Mesure                        | Exemple d'usage / définition                                                                                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crête                         | Amplitude maximale (`max(\|y\|)`) d'un signal                                                                                                                                                                                      |
| Crête-à-crête                 | Excursion totale (`max − min`)                                                                                                                                                                                                     |
| Moyenne                       | Composante continue (moyenne pondérée par le pas)                                                                                                                                                                                  |
| Efficace (RMS)                | Valeur efficace (`√(moyenne de y²)`, intégrée exactement sur chaque segment linéaire entre les points de la courbe, en tenant compte du pas variable ; `≈ 0,707 × crête` pour une sinusoïde pure sur un nombre entier de périodes) |
| Temps de montée (10 % → 90 %) | Rapidité d'un front montant (`≈ 2,2 RC` en `.tran`, colonne **Montée**) ; affiche `—` sur un front descendant ou si le signal ne traverse pas `10 % → 90 %` dans la plage mesurée                                                  |

En analyse fréquentielle (**`.ac`**), un tableau **Mesures de Bode** calcule automatiquement ces
grandeurs pour chaque trace affichée (en interpolant sur l'échelle logarithmique `log10(f)`) :

| Mesure          | Définition                                                                                                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gain max (dB)   | Gain maximal atteint sur la plage de fréquences simulée                                                                                                                                                                                                                                                                          |
| Coupure (−3 dB) | Fréquence(s) où le gain passe à `Gain max − 3 dB` (marquées directement sur la courbe de gain) ; la référence est toujours le **gain maximal** (et non le gain continu : sur un filtre passe-bas avec pic de résonance `Q > 0,7`, la coupure est mesurée par rapport au pic). Affiche `—` si la courbe ne descend jamais de 3 dB |
| Bande passante  | Écart `f_haute − f_basse` lorsqu'il existe au moins deux fréquences de coupure à −3 dB (filtre passe-bande), sinon `—`                                                                                                                                                                                                           |

En analyse de bruit (**`.noise`**), un tableau **Bruit total intégré** affiche sous la courbe les
valeurs efficaces intégrées sur toute la bande simulée : le bruit total en sortie (en `V eff.`) et
le bruit total ramené à l'entrée (en `V eff.` ou `A eff.` selon la source d'entrée).

## Export

- Les **courbes en image** (bouton **Exporter image** dans la barre d'outils des analyses
  `.tran`, `.ac`, `.dc` et `.noise`) :
  - Format **PNG** ou **SVG** (vectoriel, net à toutes les tailles) et **Fond blanc** ou
    **Transparent** ; tes deux derniers choix sont conservés pour les exports suivants (tu peux
    aussi les régler ou les réinitialiser dans **Paramètres**, <kbd>Ctrl+,</kbd>).
  - L'image reprend fidèlement l'affichage courant (traces cochées, plage zoomée, axes et titres,
    légende, et curseurs verticaux `C1`/`C2` avec leurs valeurs s'ils sont affichés — les lignes
    horizontales des modes **Horizontal** et **Croix** ne sont pas reprises dans l'image exportée,
    seules les barres verticales apparaissent en mode **Croix**) dans les couleurs du **thème
    clair**, quel que soit le thème actif de l'application, pour rester lisible à l'impression.
  - Lorsqu'il y a **plusieurs graphiques** (le **Gain** et la **Phase** d'un diagramme de Bode, ou
    les graphiques ajoutés en `.tran` et `.dc`), tu peux cocher ceux à inclure : ils sont réunis dans une seule image, l'un sous
    l'autre, avec leurs axes X alignés.
  - Le diagramme de **Nyquist** et le spectre **FFT** ne s'exportent pas en image. Pour Nyquist,
    **Exporter CSV** donne les valeurs à retracer ailleurs.
- Les **courbes** en CSV (bouton **Exporter CSV** et son menu **▾** dans le panneau Résultats) :
  - **Courbes affichées** (clic direct sur **Exporter CSV**) : exporte l'axe des abscisses et les
    traces cochées dans la légende (avec leurs unités ; Gain et Phase en `.ac`, densités de bruit
    en `.noise`, ou chaque courbe active dans un `.step`). En `.op` et `.tf`, le bouton
    **Exporter CSV** du tableau exporte directement les lignes du tableau (en `.op` balayé, une
    colonne par valeur balayée).
  - **Toutes les valeurs brutes** (via le menu **▾** à droite de **Exporter CSV**) : exporte
    **toutes** les traces calculées par la simulation et toutes les étapes d'un balayage `.step`,
    même celles masquées dans la légende ou dans la barre d'étapes (sans inclure les sondes
    différentielles, les sondes de puissance ni d'éventuelles formules personnalisées). En `.dc`
    décroissant, les lignes sont triées par abscisse croissante comme sur les courbes ; en `.ac`,
    chaque trace est exportée avec ses parties réelle et imaginaire (`Re` et `Im`) afin de pouvoir
    refaire n'importe quel calcul complexe dans Excel, LibreOffice Calc ou Python
    (`pandas.read_csv`).
  - Dans un **grand balayage `.step`** en `.tran` (par exemple 100 étapes de 1000 points), une seule
    colonne de temps commune à toutes les étapes donnerait un fichier trop gros. Chaque étape a
    alors **sa propre colonne de temps**, suivie de ses courbes, avec exactement les points calculés
    par la simulation.
- Le **schéma** en PNG ou en SVG (net à toutes les tailles), pour un rapport.
- La **netlist** SPICE, pour la comparer avec LTspice ou la simuler ailleurs.

## Spectre FFT

En analyse transitoire (**`.tran`**), le bouton **FFT** affiche le spectre fréquentiel d'une courbe
temporelle sous le graphique principal :

- **Rééchantillonnage automatique** : les pas de temps variables de ngspice sont rééchantillonnés
  linéairement sur une grille uniforme avant le calcul de la transformée de Fourier rapide. Comme ce
  rééchantillonnage n'applique pas de filtre anti-repliement, un pas de temps adaptatif ou
  sous-échantillonné peut provoquer du repliement spectral (**aliasing**) si le circuit contient des
  composantes rapides au-dessus de `fs / 2` ; une note discrète le signale alors au-dessus du
  spectre.
- **Choix de la trace** : le menu **Trace** permet de passer d'un signal temporel à un autre (y
  compris d'une étape à l'autre lors d'un balayage `.step`, calculée sur le pas de temps exact de
  l'étape).
- **Échelle et fenêtrage** : bascule entre l'amplitude **Linéaire** et **dB**, ainsi qu'entre la
  fenêtre de **Hann** (par défaut, qui limite les fuites spectrales) et la fenêtre
  **Rectangulaire**.
- **Pic principal et zoom** : la fréquence dominante (hors composante continue) et son amplitude
  sont indiquées au-dessus du spectre ; le zoom à la souris, à la molette et le double-clic
  fonctionnent comme sur les autres courbes.

## Écouter une courbe (`.tran`)

En analyse transitoire (**`.tran`**), le bouton **Écouter** (à côté de **FFT**) convertit la trace
sélectionnée en signal audio via l'API Web Audio du navigateur, afin d'entendre directement l'effet
d'un filtre ou d'un écrêtage :

- **Rééchantillonnage et boucle** : les pas de temps adaptatifs sont rééchantillonnés à `44,1 kHz` ;
  si la simulation est courte (par ex. quelques millisecondes), le signal est répété jusqu'à
  `1,5 s` pour que la hauteur soit bien audible (une sinusoïde à `440 Hz` s'entend comme un _la_).
- **Volume protégé** : la composante continue est retirée, l'amplitude maximale est normalisée et
  plafonnée pour éviter toute saturation brutale, et un court fondu en entrée/sortie évite les
  clics. Clique sur **Arrêter** pour interrompre la lecture à tout moment.
