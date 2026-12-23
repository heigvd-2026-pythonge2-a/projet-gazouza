# Fixtures de référence

Circuits d'exemple qui figent le **contrat d'API** (`backend/app/models/`, format de schéma
**version 2**, décrit dans [`docs/format-schema.md`](../../docs/format-schema.md)). Chacun peut
développer sa partie contre ces fichiers sans attendre les autres :

| Fichier | Format | Produit par | Utilisé par |
|---|---|---|---|
| `schematic.json` | `Schematic` | Éditeur (Noé) | Netlist (Damien) |
| `analysis.json` | `Analysis` | Éditeur / panneau de simulation | API (Damien), moteur (Antoine) |
| `netlist.cir` | texte SPICE | Netlist (Damien) | ngspice (Antoine) |
| `netlist.json` | `NetlistResult` | Netlist (Damien) | Moteur (Antoine), sondes (Noémi) |
| `result.json` | `SimulationResult` | Moteur (Antoine) | Courbes et sondes (Noémi) |
| `circuit.asc` | schéma LTspice | Import (Damien) | Import `.asc` (Damien) |

`circuit.asc` est le même circuit dessiné dans LTspice. Le test `test_asc_gives_the_reference_netlist`
(`backend/tests/test_import_asc.py`) vérifie que son import donne exactement `analysis.json` et
`netlist.cir`, et `test_imported_asc_simulates` qu'il se simule sans erreur.

À la racine, `library.json` est la réponse exacte de `GET /api/library` (liste de
`LibraryComponent`), produite par la bibliothèque du backend (Damien) et utilisée par les tests
de l'éditeur (Noé) à la place du backend. Le test `test_library_fixture_is_the_route_answer`
échoue si elle n'est plus à jour : régénérez-la avec `uv run python scripts/export_library.py`
(dans `backend/`).

Les tests `backend/tests/test_fixtures.py` vérifient que tous ces fichiers respectent le contrat
(et que les fils, sources et correspondances pointent vers des éléments qui existent).
Si vous changez un modèle Pydantic, la CI vous forcera à mettre les fixtures à jour.

## Circuits

| Dossier | Circuit | Analyse | Ce qu'il montre |
|---|---|---|---|
| `divider_op` | Diviseur 10 V, R1 = R2 = 1 kΩ | `.op` | Étiquettes `in` / `out`, deux masses, textes libres mis en forme (titre encadré, note bleue en italique), ignorés par la netlist |
| `rc_tran` | Échelon 0 → 5 V sur un RC (1 kΩ, 1 µF, τ = 1 ms), sur 5 ms | `.tran` | Source `pulse`, `max_step` |
| `lowpass_ac` | Passe-bas RC (1 kΩ, 159,15 nF, fc = 1 kHz) | `.ac` | Source d'entrée désignée par l'analyse (`AC 1` ajouté) |
| `loaded_divider_dc` | R1 = R2 = R3 = 1 kΩ, V1 balayée de 0 à 10 V | `.dc` | Jonction en « T », noms automatiques `n1`, `n2` |
| `half_wave_rectifier` | Sinus 5 V / 50 Hz, diode de redressement `D_RECT`, charge 1 kΩ, sur 40 ms | `.tran` | Diode et son `.model` écrit dans la netlist ; sortie à 0 V sur les alternances négatives |
| `shorted_resistor_op` | Diviseur 10 V (R1 = R2 = 1 kΩ) et R3 dont un fil relie les deux pattes | `.op` | Avertissement `SHORTED_COMPONENT` sur R3 (nœud `n2`), courant nul dans R3 ; fil avec des points de passage |
| `transformer_supply` | Sinus 230 V crête / 50 Hz, transformateur T1 de rapport 10, diode `D_RECT`, filtrage 100 µF, charge 1 kΩ, sur 60 ms | `.tran` | Transformateur (#613) : sous-circuit `PSICE_TRANSFORMER` appelé par `XT1`, 23 V crête au secondaire (`sec`), sortie `out` filtrée (18,6 à 22,3 V en régime établi) ; jonction en « T » à la sortie de la diode |
| `formula_source` | Sinus 1 V / 1 kHz sur `in`, source B1 `V = 2*v(in)` sur `out`, charge 1 kΩ, sur 3 ms | `.tran` | Source à formule (#614) : `B1 out 0 V=2*v(in)` dans la netlist, le nœud `in` lu par son étiquette (aucun fil ne relie V1 à B1) ; `out` vaut le double de `in` (2 V crête) |

Balayage d'un paramètre (`.step`, #608) : `lowpass_ac/step.json` est le champ `step` d'une
requête (C1 = 100 nF, 159,15 nF, 330 nF) et `lowpass_ac/result_step.json` la réponse de
`POST /api/simulate` (un `axis` et des `traces` par valeur dans `steps`). Produits par
`uv run python scripts/export_step_fixture.py` (dans `backend/`), avec ngspice.

Balayage en température (#611) : sur le redresseur, `half_wave_rectifier/analysis_temperature.json`
est un `.dc` de V1 de 0 à 5 V, `step_temperature.json` le champ `step` (−20, 27 et 80 °C) et
`result_temperature.json` la réponse de `POST /api/simulate` (`sweep.unit` = `°C`). À 5 V, la
tension aux bornes de la diode passe de 0,72 V à −20 °C à 0,54 V à 80 °C, soit environ
−1,8 mV/°C. Produits par le même script ; `tests/test_api_step.py` vérifie que la route donne
toujours ce résultat et que la pente reste proche de −2 mV/°C.

Fonction de transfert (`.tf`, #609) : `divider_op/analysis_tf.json` est l'analyse d'une requête
(entrée V1, sortie `out`) et `divider_op/result_tf.json` la réponse de `POST /api/simulate`
(objet `transfer` : gain 0,5 V/V, 2 kΩ en entrée, 500 Ω en sortie). Produits par ngspice ;
`tests/test_api_tf.py` vérifie que la route donne toujours ce résultat.

Analyse de bruit (`.noise`, #610) : `divider_op/analysis_noise.json` (entrée V1, sortie `out`,
10 Hz à 100 kHz, 2 points par décade) et `divider_op/result_noise.json` la réponse de
`POST /api/simulate` (objet `noise`) : 2,88 nV/√Hz en sortie, le bruit thermique √(4kTR) de
R1 // R2 = 500 Ω à 27 °C, et le double ramené à l'entrée (gain 0,5). Produits par ngspice ;
`tests/test_api_noise.py` vérifie que la route donne toujours ce résultat.

Netlists de ces analyses : `divider_op/netlist_tf.json`, `divider_op/netlist_noise.json` et
`half_wave_rectifier/netlist_temperature.json` sont les réponses de `POST /api/netlist` (sans le
balayage, que cette route ne lit pas). La démo en ligne du site s'en sert pour exporter la netlist ;
`frontend/src/api/demoBackend.test.ts` vérifie qu'elles ne diffèrent de `netlist.json` que par
l'analyse.

Les mêmes circuits sont expliqués pas à pas dans
[`docs/exemples-netlist.md`](../../docs/exemples-netlist.md).

## À savoir

- Les fichiers `result.json` des huit circuits (`divider_op`, `rc_tran`, `lowpass_ac`,
  `loaded_divider_dc`, `half_wave_rectifier`, `shorted_resistor_op`, `transformer_supply` et
  `formula_source`)
  contiennent les vraies sorties produites par
  `ngspice-47`.
- Les schémas sont dessinés comme dans l'éditeur (ils s'ouvrent tels quels avec `?demo=<circuit>`,
  et dans la démo en ligne du site) : fils horizontaux ou verticaux, qui ne traversent aucun
  symbole et ne passent pas sur une broche. Le test `frontend/src/store/fixtureDrawings.test.ts`
  le vérifie. La netlist ne se sert pas des positions : les redessiner ne change ni
  `netlist.cir` ni `result.json`.
