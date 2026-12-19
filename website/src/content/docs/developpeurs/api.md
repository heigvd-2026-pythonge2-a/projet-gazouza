---
title: API du backend
description: Les routes HTTP du backend FastAPI de Psice — bibliothèque, netlist et simulation.
---

Le backend est une API **FastAPI** locale, sur le port 8000 en développement. Le contrat est
défini par les modèles Pydantic de `backend/app/models/` et exporté dans
[`shared/openapi.json`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/shared/openapi.json).

:::tip[Documentation interactive]
Backend lancé (`uv run uvicorn app.main:app --reload`), ouvre http://localhost:8000/docs pour
essayer chaque route depuis le navigateur.
:::

## Routes

| Méthode | Route                  | Reçoit                                                | Renvoie                          |
| ------- | ---------------------- | ----------------------------------------------------- | -------------------------------- |
| `GET`   | `/api/health`          | —                                                     | `{ "status": "ok" }`             |
| `GET`   | `/api/library`         | —                                                     | Liste de `LibraryComponent`      |
| `POST`  | `/api/netlist`         | `SimulationRequest`                                   | `NetlistResult`                  |
| `POST`  | `/api/simulate`        | `SimulationRequest`                                   | `SimulationResult`               |
| `POST`  | `/api/simulate/stream` | `SimulationRequest`                                   | Flux NDJSON de `SimulationEvent` |
| `POST`  | `/api/import/asc`      | `{ "text": "...", "title": "..." }` (texte du `.asc`) | `ImportResult`                   |
| `POST`  | `/api/models`          | `{ "text": "...", "file_name": "njm4565.json" }`      | `ModelFileResult`                |

### `GET /api/library`

La partie **publique** de la bibliothèque : pour chaque type, `type`, `label`, `prefix`, `pins` et
`params`. Les modèles de ligne SPICE et le texte des modèles restent dans le backend. La réponse
exacte est figée dans
[`shared/fixtures/library.json`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/shared/fixtures/library.json).

### `POST /api/import/asc`

Importe un schéma LTspice. Le client envoie le **texte** du fichier (déjà décodé) et, s'il le
veut, un titre. La réponse `ImportResult` contient le `schematic` (ou `null` si le fichier est
illisible), la première `analysis` du fichier (ou `null`), et des diagnostics : `errors`
(`IMPORT_UNREADABLE`) et `warnings` (`IMPORT_SKIPPED` pour une partie laissée de côté,
`IMPORT_CHANGED` pour une partie adaptée). L'import est partiel : toujours HTTP 200.

### `POST /api/models`

Installe un fichier de modèles (vrais modèles d'un ampli-op, d'un transistor… ajoutés à la liste
« Modèle » d'un composant, voir #416). Le client envoie le **texte** du fichier et son nom. S'il
est bon, le backend l'écrit dans le dossier de modèles de l'utilisateur (un fichier du même nom
est remplacé) et relit la bibliothèque : la réponse `ModelFileResult` donne le `type` et les
`models` ajoutés, et le prochain `GET /api/library` les contient. Sinon rien n'est écrit et
`errors` contient un `MODEL_FILE_INVALID` qui dit pourquoi. Toujours HTTP 200.

### `SimulationRequest`

Le corps de `POST /api/netlist`, `POST /api/simulate` et `POST /api/simulate/stream` :

```json
{
  "schematic": { "version": 2, "components": [], "junctions": [], "wires": [] },
  "analysis": { "kind": "tran", "stop_time": 0.005, "max_step": 1e-5 }
}
```

| `kind`  | Champs (unités SI)                                                                                                                                                               |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `op`    | aucun                                                                                                                                                                            |
| `tran`  | `stop_time`, `start_time` (début de l'enregistrement, facultatif), `points` (au moins N points, facultatif), `max_step` (facultatif)                                             |
| `ac`    | `input_source_id`, `start_frequency`, `stop_frequency`, `points_per_decade` (20 par défaut)                                                                                      |
| `dc`    | `source_id`, `start`, `stop`, `step`                                                                                                                                             |
| `tf`    | `input_source_id`, puis soit `output_pin` (`{comp, pin}`, et `output_ref_pin` facultatif), soit `output_source_id` ; résultat dans `transfer`                                    |
| `noise` | `input_source_id`, `output_pin` (`{comp, pin}`), `output_ref_pin` (facultatif), `start_frequency`, `stop_frequency`, `points_per_decade` (20 par défaut) ; résultat dans `noise` |

Champ facultatif `step` : relancer l'analyse pour plusieurs valeurs d'un composant ou de la
température (`.step`, 100 valeurs au plus) :

```json
"step": {
  "target": "component",
  "component_id": "c2",
  "values": { "kind": "list", "values": [1000, 2200, 4700] }
}
```

`target` vaut `component` (la valeur principale de `component_id` : résistance, capacité,
inductance ou valeur continue d'une source) ou `temperature` (en °C, sans `component_id`).
`values.kind` vaut `list` (`values`), `linear` (`start`, `stop`, `step`), `decade` ou `octave`
(`start`, `stop`, `points` par décade ou par octave).

Exemples complets dans `shared/fixtures/` : `lowpass_ac/step.json` (balayage de C1) et
`half_wave_rectifier/step_temperature.json` (−20, 27 et 80 °C sur un `.dc`, la tension de la
diode baisse d'environ 2 mV/°C), avec leur réponse (`result_step.json`,
`result_temperature.json`).

### `NetlistResult`

```json
{
  "netlist": "* Circuit RC\nV1 in 0 PULSE(0 5 0 1n 1n 10m 20m)\nR1 in out 1k\nC1 out 0 1u\n.tran 10u 5m 0 10u\n.end\n",
  "nets": { "in": ["w1", "w5"], "out": ["w2", "w6"], "0": ["w3", "w4"] },
  "components": { "V1": "c1", "R1": "c2", "C1": "c3" },
  "errors": [],
  "warnings": []
}
```

- `netlist` : directement exécutable par ngspice ; `""` s'il y a des erreurs.
- `nets` : nœud → fils qui le forment (clic sur un fil → tension du nœud).
- `components` : nom SPICE → id (clic sur un composant → son courant).

### `SimulationResult`

```json
{
  "analysis": "op",
  "axis": null,
  "traces": [
    { "name": "v(out)", "kind": "voltage", "unit": "V", "net": "out", "values": [5.0] },
    { "name": "i(R1)", "kind": "current", "unit": "A", "component_id": "c2", "values": [0.005] }
  ],
  "errors": [],
  "warnings": []
}
```

- `axis` : la variable indépendante (`time`, `frequency` ou la source balayée), absente pour
  `.op`.
- `traces` : une trace par tension de nœud ou courant de composant, une valeur par point de
  l'axe. Pour `.ac`, `imag` contient la partie imaginaire.
- `pin` : pour un composant à plus de deux broches (transistor), une trace par broche, nommée
  `i(Q1:C)`, `i(Q1:B)`, `i(Q1:E)` : le courant **entrant** dans cette broche (la somme des
  courants d'un transistor vaut 0). Absent pour un composant à deux broches.
- `sweep` et `steps` : seulement avec un `step` dans la requête. `sweep` dit ce qui est balayé
  (`name` : `R1` ou `temp`, `unit` : `Ω`, `F`, `H`, `V`, `A` ou `°C`) ; `steps` a une entrée
  par valeur (`value`, `axis`, `traces`), car chaque valeur a ses propres instants en `.tran`.
  `axis` et `traces` sont alors ceux de la première valeur. Si une seule valeur échoue, tout
  le balayage échoue : `errors` est rempli et `steps` est vide. Sans `step` : `sweep` vaut
  `null` et `steps` est vide.
- `transfer` : seulement pour une `.tf` réussie, sans `axis` ni `traces` : `gain` et son unité
  `gain_unit` (`V/V`, `A/A`, `Ω` ou `S`), `input_resistance` et `output_resistance` (en Ω),
  `output` (`v(out)`, `v(a,b)` ou `i(V2)`) et `input_source` (`V1`).
- `noise` : seulement pour une `.noise` réussie ; `axis` donne les fréquences et `traces` reste
  vide. `output_spectrum` (en V/√Hz) et `input_spectrum` (en `input_unit`, V/√Hz ou A/√Hz) ont
  une valeur par fréquence, `output_total` et `input_total` sont intégrés sur le balayage.
- `.tf` et `.noise` ne se combinent pas encore avec un `step` (`TF_INVALID`, `NOISE_INVALID`).
  Exemples : `divider_op/result_tf.json` et `divider_op/result_noise.json` dans
  `shared/fixtures/`.

### `POST /api/simulate/stream`

Même entrée et même résultat que `POST /api/simulate`, mais la réponse arrive **ligne par ligne**
pendant la simulation, pour afficher sa progression (#242, #548). Le type est
`application/x-ndjson` : une ligne = un objet JSON `SimulationEvent`, terminé par `\n`.

```json
{"type": "progress", "progress": {"fraction": 0.25, "value": 0.001, "target": 0.004, "unit": "s"}}
{"type": "progress", "progress": {"fraction": 0.5, "value": 0.002, "target": 0.004, "unit": "s"}}
{"type": "result", "result": {"analysis": "tran", "axis": {"name": "time", "unit": "s", "values": [0, 0.004]}, "traces": [], "errors": [], "warnings": []}}
```

- 0 ou plusieurs lignes `progress` pendant que ngspice calcule, au plus une toutes les 0,2 s.
  `fraction` (0 à 1), `value` et `target` (dans l'unité `unit`) peuvent être `null` quand ils ne
  sont pas connus. Pas de ligne `progress` pour une simulation rapide ni pour `.op` seul. Avec un
  `.step`, les champs `step` (la valeur en cours, à partir de 1) et `step_count` (le nombre de
  valeurs) disent où en est le balayage, et `fraction` porte sur tout le balayage ; sans
  `.step`, ils valent `null`.
- Exactement **1** ligne `result`, la dernière : le même `SimulationResult` que
  `POST /api/simulate`, erreurs comprises (toujours HTTP 200). Un JSON mal formé donne toujours
  **422**, avant le début du flux.
- **Arrêter** : le client ferme la connexion (`AbortController` sur le `fetch`), le backend arrête
  ngspice, comme pour `POST /api/simulate`.

Côté client, on lit le corps avec `response.body.getReader()` et on découpe sur `\n`
(`EventSource` ne sait pas envoyer un `POST` avec un corps). `POST /api/simulate` ne change pas.

## Erreurs : toujours HTTP 200

Un **circuit faux** n'est pas une erreur HTTP : la réponse est **200** avec `errors` rempli.
Chaque erreur est un `Diagnostic` :

```json
{
  "code": "DUPLICATE_NAME",
  "message": "Plusieurs composants s'appellent R1.",
  "targets": [ { "comp": "c2" }, { "comp": "c5" } ],
  "params": { "variant": "same", "name": "R1" }
}
```

| Champ     | Rôle                                                                           |
| --------- | ------------------------------------------------------------------------------ |
| `code`    | Valeur d'une liste fermée, stable (c'est ce que les tests vérifient)           |
| `message` | En français, pour l'étudiant ; peut changer                                    |
| `targets` | Les éléments à surligner : `comp`, `comp` + `pin`, `wire`, `junction` ou `net` |
| `params`  | Paramètres structurés (chaînes ou nombres) pour traduire `code` côté frontend  |

Un JSON mal formé donne **422** (validation Pydantic), un corps de plus de 8 Mio **413**, un bug du serveur **500**. Au plus 4 simulations tournent en même temps : les suivantes attendent qu'une se termine. La liste des
codes est sur la page [Messages d'erreur](/projet-gazouza/guide/erreurs/).
