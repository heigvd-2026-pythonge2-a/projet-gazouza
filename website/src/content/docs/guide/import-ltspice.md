---
title: Import LTspice (.asc)
description: Reprendre dans Psice un schéma dessiné avec LTspice — ce qui est importé, ce qui ne l'est pas.
---

Psice sait lire les fichiers **`.asc`** de LTspice, pour que tu puisses reprendre les circuits
d'un cours ou d'un laboratoire sans les redessiner.

## Importer un fichier

Clique sur le bouton **Ouvrir un schéma** de la barre d'outils (ou <kbd>Ctrl+O</kbd>) et
choisis le fichier `.asc` : le même bouton ouvre les schémas Psice et LTspice. Tu peux aussi
simplement le faire glisser depuis l'Explorateur Windows et
dépose-le sur le schéma. Si le schéma ouvert a des modifications non enregistrées, Psice te
propose de l'enregistrer d'abord.

Le circuit s'ouvre comme un **nouveau schéma non enregistré**, avec l'analyse du fichier déjà
réglée dans la barre d'outils : tu peux cliquer sur **Simuler** tout de suite. Si une partie du
fichier n'a pas pu être reprise telle quelle, une fenêtre liste les remarques (voir plus bas).

## Ce qui est importé

- Les **composants du périmètre** de Psice : résistances, condensateurs (aussi polarisés, et
  aussi dessinés avec les symboles européens de LTspice : `EuropeanResistor`, `EuropeanCap`…),
  bobines, sources de tension et de courant (y compris les piles et batteries), masses et
  étiquettes de nœud, diodes (une Schottky devient une diode générique), Zener et LED,
  amplis-op (idéal et réels), comparateur LT1018 (symbole `Comparators\LT1018`, qui devient un
  ampli-op réel de modèle LT1018), transistors NPN, PNP et MOSFET canal N et P.
- Les **fils**, avec leurs connexions : un fil qui touche le milieu d'un autre devient une
  jonction, et des fils qui passent l'un sur l'autre sur une longueur ne forment plus qu'un
  seul tracé, avec une jonction là où ils se séparent.
- La **mise en page** : les composants restent où LTspice les place. Les symboles de Psice n'ont
  pas la taille de ceux de LTspice, alors un nœud dont un fil traverserait un symbole ou
  passerait sur un autre fil est redessiné, comme à la main : chaque fil sort de sa broche vers
  l'extérieur, contourne les symboles et ne croise les autres fils qu'à angle droit. Une masse
  reliée à une seule broche se place juste en dessous (si ni sa broche ni son symbole n'y
  touchent un fil ; sinon elle reste à sa place), et une étiquette posée au milieu d'un fil
  se décale au bout d'un petit fil. Ce qui est relié ne change jamais.
- Les **commentaires** (textes `;` de LTspice), en textes libres sur le schéma, avec leur
  taille, leur alignement et leur sens (horizontal ou vertical). Leur position est approchée :
  déplace-les si besoin.
- La **direction** des étiquettes (port `In`, `Out` ou `BiDir` de LTspice) : entrée, sortie ou
  bidirectionnelle. Elle ne change que le dessin du drapeau. Une étiquette sans port est en
  **Automatique** : Psice déduit sa direction du circuit.
- Les **valeurs**, converties au format de Psice. Une valeur écrite avec un paramètre
  (`{R}`, `{2*R}`) prend le nombre défini par le `.param` du fichier : l'import remplace chaque
  paramètre par sa valeur, dans les composants comme dans l'analyse, et un avertissement donne
  les valeurs utilisées. Pour les régler à nouveau, crée les
  [paramètres du schéma](/projet-gazouza/guide/valeurs-et-unites/#valeurs-écrites-comme-formule).
- Les **sources commandées** `E`, `G`, `F` et `H` avec un gain. En LTspice, `F` et `H` n'ont que
  deux broches et nomment la source de tension que traverse le courant de commande (`Vs 10`) :
  si c'est une source de **0 V** (un ampèremètre), le `F` ou le `H` de Psice prend sa place, ses
  broches `c+` et `c-` sur celles de la source, qui disparaît (celui de Psice contient déjà sa
  source de 0 V).
- Les **bobines couplées** (`K1 L1 L2 1`) : les deux bobines deviennent un **transformateur**
  nommé `K1`, de rapport √(L1 / L2) et d'inductance du primaire L1 ; `L1` est le primaire. Le
  transformateur de Psice est parfait : un couplage de 0,95 à 1 devient 1, avec un avertissement.
- Les **sources à formule** `B` (symboles `bv`, `bi` et `bi2`) : `V=2*V(in)` devient une
  [source à formule](/projet-gazouza/guide/composants/#sources-à-formule) de Psice, de formule
  `2*V(in)` ; la puissance `**` de LTspice devient `^`.
- Les **formes d'onde** des sources (`PULSE`, `SIN`, `PWL`, continu). Les temps relatifs d'une
  `PWL` (`+1m` : 1 ms après le point précédent) deviennent des temps absolus.
- Les **composants réels** que la bibliothèque de Psice connaît, avec leur vrai modèle : un
  `LT1055`, un `1N4148` ou un `2N2222A` de LTspice reste un LT1055, un 1N4148 ou un 2N2222A, sans
  avertissement. Un ampli-op est reconnu par son nom même sans le dossier `OpAmps\`. Les modèles
  que tu as ajoutés toi-même sont reconnus de la même façon.
- La **résistance série** des bobines : `Rser=1m`, la valeur par défaut de LTspice, est
  justement celle que Psice met dans toutes les bobines, sans avertissement. Une autre valeur
  est remplacée par 1 mΩ, avec un avertissement.
- Les **tensions initiales** `.ic V(nœud)=…` d'un nœud nommé : elles vont dans le champ
  « Tension initiale » des étiquettes de ce nœud. Un nœud sans étiquette (`V(N001)`), un
  courant (`I(L1)`) ou une tension entre deux nœuds (`V(a,b)`) ne sont pas repris, avec un
  avertissement.
- La **première analyse** du fichier (`.op`, `.tran`, `.ac`, `.dc`, `.tf` ou `.noise`). Un
  balayage `.ac` par octave (`oct`) ou linéaire (`lin`) devient un nombre de points par décade,
  avec un avertissement. Pour `.dc`, seul le premier balayage d'une source est gardé (pas de
  balayage en température ni logarithmique). Le début de l'enregistrement d'une `.tran`
  (`Tstart`, son 3e nombre) est repris dans le réglage **Début**. Une `.tf` (`.tf V(out) V1`,
  `.tf V(a,b) V1` ou `.tf I(V2) V1`) et une `.noise` (`.noise V(out) V1 dec 20 10 100k`) sont
  reprises. Pour une tension de sortie, le nœud doit porter une étiquette, les deux nœuds pour
  `V(a,b)` (la masse, `0` ou `gnd`, compte comme nommée) ; un nœud sans étiquette (`V(N001)`)
  n'est pas repris, avec un avertissement. Comme pour `.ac`, un balayage `.noise` par octave ou
  linéaire devient un nombre de points par décade.

Les positions sont ramenées sur la grille de Psice. Les noms de nœuds sont gardés, y compris
`v+`, `+15` ou `5V` ; un nom que Psice n'accepte pas (`V out`, `15`, `n3`, `time`) devient
`V_out`, `N_15`, `N_n3` ou `N_time`, avec un avertissement. Les noms des composants sont gardés,
y compris `U1`, `U2` pour les amplis-op ; un nom qui ne commence pas par la lettre de son type
(`Load` pour une résistance) devient `RLoad`, avec un avertissement.

## Ce qui ne l'est pas

Tout ce que Psice ne sait pas reprendre est **signalé par un avertissement** en français, au lieu
d'être ignoré en silence. Par exemple :

- une directive inconnue (`.meas`, `.step`…) : « La directive … est ignorée » ;
- plusieurs analyses : seule la première est gardée ; un `.dc` qui balaie autre chose qu'une source
  n'est pas repris ;
- deux composants du même nom, ou un transformateur qui prendrait le nom d'un autre composant : le
  second est renommé (`R1_2`) ;
- un nombre de cycles sur une source `PULSE` ou `SIN` ;
- un couplage `K` de plus de deux bobines, plus faible que 0,95 ou dont une inductance est une
  formule : les bobines restent, sans couplage, et un avertissement dit pourquoi ;
- une source commandée décrite par une formule, une table, `Laplace=` ou `POLY`, ou un `F` / `H`
  sans source de commande, ou dont la source de commande n'est pas une source de tension de 0 V (sert déjà à un autre, ou est balayée par `.dc`) :
  elle n'est pas reprise ;
- une source `B` dont la formule utilise une fonction propre à LTspice (`if`, `Random`,
  `absdelay`…), un paramètre `{X}`, le courant d'autre chose qu'une source de tension (`I(R1)`)
  ou un nœud sans étiquette (`V(N001)`), ou une formule vide (`V=`) : elle n'est pas reprise, et le
  message donne la formule et ce qui ne va pas (par exemple « le nœud « N001 » n'existe pas ») ;
- une source `PWL` qui se répète (`REPEAT`), lit ses points dans un fichier (`file=`) ou a un
  facteur d'échelle (`TIME_SCALE_FACTOR`, `VALUE_SCALE_FACTOR`), ou une forme d'onde `EXP` : la forme d'onde n'est pas reprise et la source vaut 0 (V ou A) ;
- une valeur absente : la valeur par défaut est utilisée ;
- deux étiquettes différentes sur le même nœud : LTspice n'en fait qu'un nœud, Psice garde le
  nom de la première ; une étiquette reliée à la masse devient une masse ;
- un modèle LTspice que la bibliothèque de Psice n'a pas : celui d'une diode (`1N914`…) est
  remplacé par le modèle générique de Psice le plus proche (signal, redressement, LED de la
  couleur indiquée dans le nom du modèle, rouge sinon) ; celui d'un transistor (`2N3904`,
  `BSS123`…) ou d'un ampli-op réel (`LT1001`…), par le modèle générique de Psice ;
- une Zener que la bibliothèque n'a pas devient une
  [diode Zener idéale](/projet-gazouza/guide/composants/#diodes) de sa tension : celle du
  `.model` du fichier (`BV=` ou `Vrev=`, comme la diode idéale de LTspice
  `.model Zen_Ideal D(... Vrev=2V)`), sinon celle écrite dans son nom (`BZX84C6V2` : 6,2 V).
  Sans tension connue, elle prend la Zener de 5,1 V de la bibliothèque. Une diode dessinée avec
  le symbole de diode normal (ou de Schottky) devient aussi une Zener idéale si son `.model` du
  fichier est une diode idéale de LTspice avec `Vrev=` de 50 V au plus. Un `BV=` seul ne suffit
  pas : presque toutes les diodes de redressement et Schottky en ont un, elle reste une diode
  ordinaire ;
- un modèle proche de celui de la bibliothèque, à une lettre de gamme près (`2N2222` pour
  `2N2222A`, `BC547` pour `BC547B`) : le modèle de Psice est pris, avec un avertissement ;
- un ampli-op qui a une broche de plus que celui de Psice (`SHDN` pour l'arrêt, `COMP`…) : cette
  broche est laissée de côté. Les autres se branchent normalement, aussi pour les symboles au
  brochage particulier (`UniversalOpamp2`, `LT1818`, `LT1784`…) ;
- un composant du dossier `OpAmps\` de LTspice qui n'est pas un ampli-op ordinaire (ampli
  d'instrumentation `LT1167`, ampli différentiel `LTC6363`…) : ses broches ne tombent pas sur les
  fils, l'avertissement les nomme pour que tu refasses les liaisons ;
- un symbole que Psice ne connaît pas (MOSFET à 4 broches `nmos4`/`pmos4`, interrupteur commandé `sw`…) : il est
  laissé de côté. C'est aussi le cas du comparateur `LT1011` : son symbole LTspice a des broches
  GND, BAL et STROBE que le modèle de Psice n'a pas. Place-le à la main (ampli-op réel, modèle
  LT1011).

## Après l'import

Le schéma importé est un schéma Psice comme un autre : tu peux le modifier, l'enregistrer en
`.psice` (<kbd>Ctrl+S</kbd> te demande où) et le simuler. Le fichier `.asc` d'origine n'est
jamais modifié.
