---
title: Circuits de référence
description: Les fixtures partagées de Psice — huit circuits qui figent le contrat d'API entre les modules.
---

Le dossier
[`shared/fixtures/`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/tree/main/shared/fixtures)
contient des circuits d'exemple qui **figent le contrat d'API**. Chaque module développe et teste
sa partie contre ces fichiers, sans attendre les autres.

## Les huit circuits

| Dossier               | Circuit                                                                          | Analyse | Ce qu'il montre                                                                |
| --------------------- | -------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `divider_op`          | Diviseur 10 V, R1 = R2 = 1 kΩ                                                    | `.op`   | Étiquettes `in` / `out`, deux masses                                           |
| `rc_tran`             | Échelon 0 → 5 V sur un RC (1 kΩ, 1 µF, τ = 1 ms), sur 5 ms                       | `.tran` | Source `pulse`, `max_step`                                                     |
| `lowpass_ac`          | Passe-bas RC (1 kΩ, 159,15 nF, f<sub>c</sub> = 1 kHz)                            | `.ac`   | Source d'entrée désignée par l'analyse (`AC 1` ajouté)                         |
| `loaded_divider_dc`   | R1 = R2 = R3 = 1 kΩ, V1 balayée de 0 à 10 V                                      | `.dc`   | Jonction en « T », noms automatiques `n1`, `n2`                                |
| `half_wave_rectifier` | Sinus 5 V / 50 Hz, diode de redressement, charge 1 kΩ, sur 40 ms                 | `.tran` | Diode et son `.model` écrit dans la netlist                                    |
| `shorted_resistor_op` | Diviseur 10 V et R3 dont un fil relie les deux pattes                            | `.op`   | Avertissement `SHORTED_COMPONENT`, fil avec des points de passage              |
| `transformer_supply`  | Sinus 230 V crête / 50 Hz, transformateur 10:1, diode, 100 µF et 1 kΩ, sur 60 ms | `.tran` | Transformateur (sous-circuit `XT1`) : 23 V crête au secondaire, sortie filtrée |
| `formula_source`      | Sinus 1 V / 1 kHz, source B `V = 2*v(in)`, charge 1 kΩ, sur 3 ms                 | `.tran` | Source à formule : `v(in)` lu par son étiquette, sortie de 2 V crête           |

Les fichiers `result.json` sont les **vraies sorties** de ngspice-47.

## Les fichiers d'un circuit

| Fichier          | Format             | Produit par                     | Utilisé par                      |
| ---------------- | ------------------ | ------------------------------- | -------------------------------- |
| `schematic.json` | `Schematic`        | Éditeur (Noé)                   | Netlist (Damien)                 |
| `analysis.json`  | `Analysis`         | Éditeur / panneau de simulation | API (Damien), moteur (Antoine)   |
| `netlist.cir`    | texte SPICE        | Netlist (Damien)                | ngspice (Antoine)                |
| `netlist.json`   | `NetlistResult`    | Netlist (Damien)                | Moteur (Antoine), sondes (Noémi) |
| `result.json`    | `SimulationResult` | Moteur (Antoine)                | Courbes et sondes (Noémi)        |
| `circuit.asc`    | schéma LTspice     | Import (Damien)                 | Import `.asc` (Damien)           |

Seuls les quatre premiers circuits ont un `circuit.asc` ; ce sont aussi ceux du bouton
**Exemples** de l'éditeur. La [démo en ligne](/projet-gazouza/demarrer/essayer/) sait simuler les
huit, puisqu'elle répond avec leurs fichiers `result.json`.

Quelques circuits ont aussi des requêtes et réponses pour les autres analyses, produites par
ngspice et vérifiées par les tests de l'API (leurs netlists, `netlist_*.json`, sont les réponses de
`POST /api/netlist`) :

| Fichiers                                                         | Contenu                                                                                       |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `lowpass_ac/step.json`, `lowpass_ac/result_step.json`            | Balayage de C1 (100 nF, 159,15 nF, 330 nF) : le champ `step` et la réponse avec ses `steps`   |
| `divider_op/analysis_tf.json`, `divider_op/result_tf.json`       | Fonction de transfert de V1 vers `out` : gain 0,5 V/V, 2 kΩ en entrée, 500 Ω en sortie        |
| `divider_op/analysis_noise.json`, `divider_op/result_noise.json` | Bruit de 10 Hz à 100 kHz : 2,88 nV/√Hz en sortie, le bruit thermique de R1 // R2 = 500 Ω      |
| `half_wave_rectifier/{analysis,step,result}_temperature.json`    | `.dc` de V1 de 0 à 5 V à −20, 27 et 80 °C : la tension de la diode baisse d'environ 1,8 mV/°C |

La démo en ligne répond aussi à ces requêtes : le balayage de C1 du filtre passe-bas, le `.tf` et le
`.noise` du diviseur de tension, et le balayage en température du redresseur.

À la racine, `library.json` est la réponse exacte de `GET /api/library`, utilisée par les tests
de l'éditeur à la place du backend.

## Exemple : le diviseur de tension

```
* Diviseur de tension
V1 in 0 DC 10
R1 in out 1k
R2 out 0 1k
.op
.end
```

Résultat attendu : v(in) = 10 V, v(out) = 5 V, i(R1) = 5 mA, et i(V1) = −5 mA (en SPICE, le
courant d'une source qui débite est négatif).

## Garde-fous

Les tests de `backend/tests/test_fixtures.py` vérifient que tous ces fichiers respectent le
contrat (et que fils, sources et correspondances pointent vers des éléments qui existent). Si
un modèle Pydantic change, la CI oblige à mettre les fixtures à jour. Le test
`test_asc_gives_the_reference_netlist` vérifie aussi que l'import de `circuit.asc` donne
exactement la même analyse et la même netlist.

Le pas à pas complet des circuits est dans
[`docs/exemples-netlist.md`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/docs/exemples-netlist.md).
