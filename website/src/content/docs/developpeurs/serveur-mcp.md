---
title: Serveur MCP (IA)
description: Brancher un assistant IA (Claude Code, Claude Desktop…) sur le backend de Psice pour lister les composants, vérifier, simuler et importer des schémas.
---

Le backend de Psice contient un petit serveur [MCP](https://modelcontextprotocol.io) (Model
Context Protocol). Un assistant IA qui le connaît (Claude Code, Claude Desktop ou un autre client
MCP) peut alors **construire un schéma, le vérifier, le simuler et lire les résultats** sans
recopier de JSON ni de courbes à la main.

Le serveur n'ajoute aucune logique : chaque outil appelle la même fonction que la route HTTP
correspondante. Les réponses sont donc exactement celles de l'éditeur (mêmes `Diagnostic`, même
netlist), et le contrat d'API ne change pas. Tout reste **local** : le client IA lance le serveur
sur ton ordinateur et lui parle par l'entrée et la sortie standard (transport `stdio`). Il
n'utilise aucune nouvelle dépendance.

## Outils

| Outil             | Route équivalente      | Ce qu'il fait                                                                        |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------ |
| `list_components` | `GET /api/library`     | Les types de composants, leurs broches (positions sur la grille) et leurs paramètres |
| `build_netlist`   | `POST /api/netlist`    | Vérifie un schéma et donne sa netlist SPICE, avec les erreurs et avertissements      |
| `simulate`        | `POST /api/simulate`   | Simule avec ngspice et renvoie un **résumé** de chaque courbe (voir ci-dessous)      |
| `import_asc`      | `POST /api/import/asc` | Convertit un schéma LTspice `.asc` en schéma Psice, prêt à enregistrer en `.psice`   |

Un schéma se donne soit en JSON (`schematic` : le contenu d'un fichier `.psice`, avec ou
sans l'enveloppe de l'éditeur), soit par son chemin (`path`). Un `.asc` se donne par son texte
(`text`) ou son chemin (`path`). Seuls les fichiers `.psice` / `.json` (2 Mo au plus, anciens `.psice.json` compris) et
`.asc` (1 Mo au plus) sont lus.

### Résumé d'une simulation

Le serveur MCP traite une demande à la fois et n'a pas de bouton Arrêter : une simulation y est
arrêtée au bout d'**une minute** (une heure dans l'éditeur), comme par ce bouton. La réponse a
alors `stopped_after_seconds: 60` et l'erreur `SIMULATION_FAILED` (variante `cancelled`).

Une simulation peut produire des dizaines de milliers de points : `simulate` ne les renvoie pas
tous. Pour chaque tension et chaque courant :

- `.op` : la valeur ;
- `.tran` et `.dc` : minimum, maximum, première et dernière valeur, et quelques points
  `[x, valeur]` répartis sur l'axe ;
- `.ac` : gain en dB au début, à la fin et au maximum (avec sa fréquence), la fréquence à −3 dB
  après le maximum (interpolée entre deux points), et quelques points
  `[fréquence, gain en dB, phase en degrés]`.
- `.tf` : pas de courbe, l'objet `transfer` (gain et son unité, résistances d'entrée et de
  sortie) ;
- `.noise` : pas de courbe, l'objet `noise` sans les spectres complets (bruits totaux, unités) et
  quelques points `[fréquence, sortie en V/√Hz, entrée]`.

Avec l'argument facultatif `step` (le même champ que dans
[`POST /api/simulate`](/projet-gazouza/developpeurs/api/) : un composant ou la température),
l'analyse est relancée pour chaque valeur : `sweep` dit ce qui est balayé et `steps` donne, pour
chaque valeur (`value`), le résumé de ses courbes ; `traces` est alors vide.

Deux arguments facultatifs : `signals` (seulement ces courbes, par exemple `["v(out)"]` ou un nom
de nœud) et `samples` (nombre de points par courbe, de 0 à 200, 10 par défaut). Un nom de courbe
inconnu est signalé avec la liste des courbes disponibles.

### Ressources

Le serveur donne aussi à lire le format des schémas (`psice://docs/format-schema`, c'est-à-dire
`docs/format-schema.md`) et les [circuits de référence](/projet-gazouza/developpeurs/circuits-de-reference/)
(`psice://fixtures/rc_tran`…), comme exemples complets.

## Brancher un client

Il faut le dépôt cloné et `uv sync` lancé une fois dans `backend/` (voir
[Environnement de développement](/projet-gazouza/developpeurs/environnement/)). Le serveur se
lance avec :

```powershell
uv run --directory backend python -m app.mcp
```

Lancé à la main, il attend des messages et n'affiche rien : c'est normal, c'est le client IA qui
le démarre et lui parle.

### Claude Code

Depuis la racine du dépôt, dans PowerShell (`$PWD` y est remplacé par le chemin complet) :

```powershell
claude mcp add psice -- uv run --directory "$PWD/backend" python -m app.mcp
```

Ensuite, demande simplement : « simule le filtre RC de `shared/fixtures/lowpass_ac` en AC et
donne-moi sa fréquence de coupure ».

### Claude Desktop

Dans le fichier de configuration (menu Paramètres, Développeur, « Modifier la configuration »),
avec le chemin complet du dossier `backend` :

```json
{
  "mcpServers": {
    "psice": {
      "command": "uv",
      "args": [
        "run",
        "--directory",
        "C:\\Users\\<toi>\\Documents\\projet-gazouza\\backend",
        "python",
        "-m",
        "app.mcp"
      ]
    }
  }
}
```

Redémarre Claude Desktop : les quatre outils de Psice apparaissent dans la liste des outils.

## Pour les développeurs

- Code : `backend/app/mcp/` (`protocol.py` pour le protocole JSON-RPC, `tools.py` pour les
  outils et les ressources). Tests : `backend/tests/test_mcp.py`.
- La sortie standard ne transporte que le protocole : ce qu'une bibliothèque y écrirait pendant un
  outil part dans la sortie d'erreur, comme le journal.
- Une erreur d'argument (schéma qui ne suit pas le format, fichier illisible) revient à l'IA comme
  résultat d'outil en erreur (`isError`), pour qu'elle corrige et réessaie. Une erreur du circuit
  (pas de masse, broche non reliée) n'est pas une erreur d'outil : elle est dans `errors`, comme
  pour l'éditeur.
- Le serveur n'est pas livré dans `Psice.zip` : il se lance depuis le dépôt.
