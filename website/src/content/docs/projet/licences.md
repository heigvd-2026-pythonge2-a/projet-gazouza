---
title: Licences
description: La licence de Psice et celles des logiciels qu'il utilise.
---

## Psice

Psice est distribué sous la **licence MIT** : tu peux l'utiliser, le modifier et le
redistribuer librement, à condition de conserver la mention de copyright. Le texte complet est
dans le fichier
[`LICENSE`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/LICENSE).

## Logiciels tiers

Psice intègre ou utilise des composants externes, soumis à leurs propres licences. Le détail
des mentions de copyright est dans
[`THIRD_PARTY_LICENSES.md`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/blob/main/THIRD_PARTY_LICENSES.md).

| Composant                 | Rôle                                    | Licence                                                                             |
| ------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| ngspice                   | Moteur de simulation (binaires inclus)  | BSD 3-Clause (+ LGPL v2/v2.1+ `KLU`/`numparam`/`sndfile.dll`, MPL-2.0 `osdi`)       |
| FastAPI, Pydantic         | API du backend                          | MIT                                                                                 |
| Uvicorn, Starlette, Click | Serveur ASGI et CLI                     | BSD 3-Clause                                                                        |
| pywebview                 | Fenêtre native                          | BSD 3-Clause                                                                        |
| pythonnet, clr-loader     | Pont Python / .NET sous Windows         | MIT                                                                                 |
| Microsoft.Web.WebView2    | Moteur de rendu web natif Windows       | Licence SDK Microsoft WebView2                                                      |
| OpenSSL                   | Chiffrement et TLS (inclus avec Python) | Apache-2.0                                                                          |
| certifi                   | Certificats racine                      | MPL-2.0                                                                             |
| PyInstaller               | Packaging de l'application              | GPL v2 avec exception (l'exécutable produit peut être distribué sous toute licence) |
| React, Vite               | Interface                               | MIT                                                                                 |
| Konva, React-Konva        | Dessin du schéma                        | MIT                                                                                 |
| uPlot                     | Courbes                                 | MIT                                                                                 |
| Zustand                   | État de l'application                   | MIT                                                                                 |
| Astro, Starlight          | Ce site                                 | MIT                                                                                 |

:::note[ngspice]
Les mentions de copyright et les termes des licences de ngspice (BSD 3-Clause, LGPL v2/v2.1+ pour `KLU`, `numparam` et `sndfile.dll`, MPL-2.0 pour `osdi`) doivent être conservés à chaque redistribution de l'application. Les code-models XSPICE inutilisés (dont `table.cm` sous GPL v2+) sont exclus de la distribution Windows par `build.ps1`.
:::

## Logo

Le dessin du logo (le P, le point, la borne, la tuile de l'icône), le script `make_brand.py` et
les icônes sont sous la licence MIT du dépôt.

**Exception** : les lettres « sice » du logo sont des contours issus de la police
**Segoe UI Semibold**, propriété de Microsoft. Ces contours sont utilisés uniquement pour le
logo ; ils ne sont pas couverts par la licence MIT, et la police elle-même n'est pas distribuée.
