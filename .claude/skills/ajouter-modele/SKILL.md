---
name: ajouter-modele
description: Écrit un fichier de modèles Psice (.json) qui ajoute le vrai modèle d'un composant (ampli-op NJM4565, TL072, LM358, transistor BC547, diode 1N5819, LED, Zener, MOSFET…) à la liste « Modèle » d'un composant existant, à partir de sa fiche technique (datasheet) ou de son nom. Utiliser dès qu'on demande d'ajouter un composant précis, un modèle SPICE ou une datasheet à Psice.
---

# Ajouter un modèle à Psice depuis une fiche technique

Le fichier produit ajoute un **choix** à la liste « Modèle » d'un composant qui existe déjà. Il
ne crée ni nouveau composant ni nouveau symbole. Format complet : section 5 de
[`docs/format-schema.md`](../../../docs/format-schema.md), « Fichiers de modèles ».

## Étapes

1. **Identifier le composant** et le type Psice qui le reçoit :

   | Composant réel | `type` | Forme attendue du modèle |
   |---|---|---|
   | Diode de signal, de redressement, Schottky | `diode` | `.model <NOM> D(...)` |
   | Diode Zener | `zener` | `.model <NOM> D(... Bv=... Ibv=...)` |
   | LED | `led` | `.model <NOM> D(...)` |
   | Ampli-op sans alimentation (idéal) | `opamp` | `.subckt <NOM> inp inn out` (3 broches) |
   | Ampli-op réel (le cas normal) | `opamp_real` | `.subckt <NOM> inp inn out vp vn` (5 broches) |
   | Transistor NPN / PNP | `npn` / `pnp` | `.model <NOM> NPN(...)` / `PNP(...)` |
   | MOSFET canal N | `nmos` | `.model <NOM> NMOS(...)` |
   | MOSFET canal P | `pmos` | `.model <NOM> PMOS(...)` |

   Pas de JFET, résistance ou condensateur : ces types n'ont pas de liste « Modèle ».
   Le dire à l'utilisateur.

2. **Trouver le modèle SPICE du fabricant** (site du fabricant, page du produit, fichier
   `.lib`/`.mod`/`.cir`), sinon la datasheet fournie. Ne jamais inventer de paramètres : si
   aucun modèle publié n'existe, calculer les paramètres principaux depuis la datasheet (Is, N,
   Rs, Bv pour une diode ; Bf, Is, Vaf pour un bipolaire ; Vto, Kp pour un MOSFET ; gain,
   produit gain-bande, saturation pour un ampli-op) et l'écrire dans le `label`
   (« d'après la fiche technique »). Indiquer dans `source` le lien ou la page utilisée.

3. **Adapter le texte** aux règles de Psice (sinon le fichier est refusé) :
   - **Nom** (`value`, et le même nom après `.model`/`.subckt` et `.ends`) : commence par une
     lettre, lettres/chiffres/`_` seulement (`D1N5819`, `Q_BC547B`, `NJM4565`). Il ne doit pas
     déjà exister : `D_SIGNAL`, `D_RECT`, `D_Z3V3`, `D_Z5V1`, `D_Z12`, `D_LED_*`, `OA_IDEAL`,
     `OA_GENERIC`, `Q_NPN_GP`, `Q_PNP_GP`, `M_NMOS_GP`, `M_PMOS_GP`, `SW_OPEN`, `SW_CLOSED`, et
     les modèles réels déjà livrés (`UA741`, `TL072`, `Q2N2222A`, `D1N4148`, `MIRF540N`… : voir
     la section « Modèles de composants réels » de `website/src/content/docs/guide/composants.md`).
     Si le composant demandé y est déjà, le dire à l'utilisateur au lieu d'écrire un fichier.
   - **ASCII seulement** : remplacer `µ` par `u`, `Ω` par rien, supprimer les commentaires
     avec accents ou `©`, les tabulations (espaces à la place).
   - **Un seul bloc** : une ligne `.model` (suites en `+`), ou un seul `.subckt` … `.ends`. Les
     `.model` à l'intérieur du `.subckt` sont permis ; un deuxième `.subckt` (sous-circuit
     imbriqué ou à côté) ne l'est pas : remplacer l'instance `X…` par son contenu.
   - **Interdits** : `.include`, `.lib`, `.func`, `.control`, et toute directive autre que
     `.model`, `.subckt`, `.ends`, `.param` ; les éléments hors liste blanche du moteur (les
     sources comportementales `B` **sont autorisées**, mais pas les modèles XSPICE `A` ni `shell`) ;
     les types de `.model` autres que `D NPN PNP NMOS PMOS NJF PJF R C L SW CSW` (pas de `VDMOS`).
     Beaucoup de macro-modèles récents (TI, ADI) utilisent des directives ou fonctions propres à
     PSpice/LTspice (`.func`, `TABLE`, syntaxe non reconnue par ngspice) : toujours tester avec
     `check_models.py` et une simulation ngspice ; sinon, chercher un autre modèle publié (souvent
     un modèle plus ancien du même circuit, ou celui d'un autre fabricant) ou l'approcher comme à
     l'étape 2.
   - **Ordre des broches d'un `.subckt`** : Psice branche dans l'ordre
     `+ - out` (`opamp`) ou `+ - out V+ V-` (`opamp_real`). Lire dans les commentaires du
     fabricant l'ordre de ses broches et **réordonner les noms sur la ligne `.subckt`**
     (les noms internes ne changent pas). Exemple : le fabricant écrit
     `.subckt NJM4565 1 2 3 4 5` avec 1 = +IN, 2 = −IN, 3 = V+, 4 = V−, 5 = OUT ; écrire
     `.subckt NJM4565 1 2 5 3 4`.

4. **Écrire le fichier** (UTF-8, `\n` dans les chaînes JSON pour les retours à la ligne) :

   ```json
   {
     "type": "opamp_real",
     "models": [
       {
         "value": "NJM4565",
         "label": "NJM4565 (JRC, gain 10⁵, 10 MHz)",
         "text": ".subckt NJM4565 1 2 5 3 4\n...\n.ends NJM4565",
         "source": "https://… (modèle SPICE du fabricant)"
       }
     ]
   }
   ```

   `label` : 80 caractères au plus, en français, affiché dans la liste. Plusieurs modèles du
   même `type` peuvent aller dans le même fichier. Écrire le fichier **hors du dépôt** (par ex.
   `Documents\`), sauf si l'équipe veut le livrer avec l'application : alors dans
   `backend/app/netlist/library/models/`, avec un test et une PR.

5. **Vérifier**, depuis `backend/` (Windows, Git Bash : `PYTHONIOENCODING=utf-8` devant) :

   ```bash
   uv run python scripts/check_models.py <chemin du fichier>
   ```

   `OK` : le fichier est accepté. `REFUSÉ` : lire la raison, corriger, relancer.

6. **Dire à l'utilisateur** comment l'installer : bouton « Ajouter un modèle » de la barre
   d'outils (groupe Fichier), qui l'installe sans redémarrer ; ou le copier dans
   `%APPDATA%\Psice\models\` (le créer s'il n'existe pas) puis redémarrer Psice. Le modèle
   apparaît dans la liste « Modèle » du composant, panneau Propriétés. Rappeler la source utilisée et, si le modèle a été approché
   depuis la datasheet, ce qui n'est pas modélisé. Pour l'essayer, le skill `creer-circuit`
   peut générer un montage de test (ampli-op en suiveur, NPN en émetteur commun) avec
   `model="<NOM>"` ; ce montage ne simule qu'une fois le fichier installé.
