---
title: Architecture
description: Comment Psice est construit — frontend React dans pywebview, backend FastAPI, ngspice embarqué.
---

Psice est une **application de bureau** faite de deux parties qui tournent sur la même machine :
une interface web affichée dans une fenêtre native, et un serveur Python local qui fait tout le
travail de simulation.

```
┌──────────────────────────── Fenêtre pywebview ─────────────────────────────┐
│  Frontend React + TypeScript (textes en français et en anglais)            │
│  ┌──────────────────────┐   ┌────────────────────────┐                     │
│  │ Éditeur de schéma    │   │ Courbes + sondes       │                     │
│  │ (Konva)              │   │ (uPlot)                │                     │
│  └──────────┬───────────┘   └───────────▲────────────┘                     │
└─────────────┼───────────────────────────┼──────────────────────────────────┘
              │  schéma (JSON)            │  progression, puis résultats (JSON)
              ▼                           │
┌─────────────────────────── Backend Python (FastAPI) ───────────────────────┐
│  api/         routes HTTP                                                  │
│  netlist/     schéma JSON → netlist SPICE, bibliothèque de composants      │
│  importers/   import .asc LTspice                                          │
│  engines/     ngspice (processus séparé), lanceur de l'application         │
│  mcp/         serveur MCP pour les assistants IA                           │
└────────────────────────────────────────────────────────────────────────────┘
```

## Principes

- Le **frontend** ne fait que l'affichage et l'édition. Toute la logique de simulation est
  dans le backend.
- Le **contrat d'API** (format du schéma et des résultats) est défini **une seule fois**, en
  Python, avec Pydantic. Les types TypeScript du frontend sont **générés** depuis le schéma
  OpenAPI de FastAPI (`openapi-typescript`) : les deux côtés ne peuvent pas diverger.
- Tout tourne **en local** : aucun hébergement, aucune connexion Internet.
- Le backend ne fait **aucun calcul géométrique** : chaque fil dit explicitement à quelle broche
  ou jonction il est accroché. Les coordonnées ne servent qu'à l'affichage.
- Les **textes affichés** sont traduits dans le frontend (`frontend/src/i18n/`, français et
  anglais). Le backend renvoie ses erreurs avec un **code** et des **paramètres**
  (`Diagnostic.code`, `Diagnostic.params`) : le frontend écrit le message dans la langue choisie.

## Le trajet d'une simulation

1. L'éditeur envoie `{ schematic, analysis }` à `POST /api/simulate/stream` (ou à
   `POST /api/simulate`, la même chose sans progression).
2. `netlist/` vérifie le schéma, regroupe les broches en nœuds (union-find), nomme les nœuds et
   écrit la netlist SPICE à partir des modèles de la bibliothèque.
3. `engines/` lance ngspice (`ngspice_con.exe`) dans un **processus séparé**, avec des
   garde-fous : pas de `.include`, taille des résultats limitée selon la mémoire disponible,
   durée limitée. ngspice écrit ses résultats dans un fichier `.raw` binaire, que le moteur lit.
   Le bouton **Arrêter** coupe la requête, et le backend tue alors ngspice.
4. Pendant le calcul, la route en streaming envoie des lignes de **progression** (JSON par
   ligne, NDJSON), puis une dernière ligne avec le résultat.
5. Le frontend reçoit des **traces** (tensions de nœuds, courants de composants) et les affiche ;
   la correspondance `nets` / `components` permet à la sonde de passer d'un clic sur un fil à la
   bonne trace.

## Stack technique

| Partie      | Technologies                                                        |
| ----------- | ------------------------------------------------------------------- |
| Frontend    | React, TypeScript, Vite, Konva, uPlot, Zustand — géré avec **pnpm** |
| Backend     | Python 3.12+, FastAPI, Pydantic — géré avec **uv**                  |
| Simulation  | ngspice 47, binaires Windows inclus dans le dépôt                   |
| Application | pywebview (fenêtre native), PyInstaller (packaging)                 |
| Qualité     | pytest, vitest, ruff, ESLint, Prettier, GitHub Actions              |
| Site web    | Astro + Starlight, déployé sur GitHub Pages                         |

## Structure du dépôt

```
projet-gazouza/
├── backend/
│   ├── app/
│   │   ├── main.py          application FastAPI, routes de simulation
│   │   ├── api/             autres routes (bibliothèque, import, fichiers de modèles),
│   │   │                    exécution des .tf, .noise et .step
│   │   ├── models/          modèles Pydantic (contrat d'API)
│   │   ├── netlist/         génération de netlist SPICE, bibliothèque de composants (library/)
│   │   ├── importers/       import .asc LTspice
│   │   ├── engines/         intégration ngspice, lanceur de l'application
│   │   └── mcp/             serveur MCP (uv run python -m app.mcp)
│   ├── vendor/ngspice/      binaires ngspice Windows
│   └── tests/
├── frontend/
│   └── src/
│       ├── editor/          éditeur de schéma
│       ├── plot/            courbes et sondes
│       ├── store/           état de l'application, annuler / rétablir
│       ├── layout/          disposition des panneaux, fenêtre Paramètres
│       ├── i18n/            traductions (fr, en)
│       └── api/             client vers le backend (types générés)
├── shared/
│   ├── openapi.json         contrat d'API exporté (généré)
│   └── fixtures/            circuits de référence partagés front / back
├── website/                 ce site (Astro Starlight)
├── assets/brand/            sources du logo et des icônes
├── docs/                    documents de conception
└── build.ps1                build complet → application Windows
```

## Qui possède quoi

Chaque module a un propriétaire. Une modification hors de son module se coordonne avec son
propriétaire.

| Chemin                                                                                                                                                 | Propriétaire                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `frontend/src/editor/`, `frontend/src/store/`                                                                                                          | Noé Guenin                                                    |
| `frontend/src/plot/`, `frontend/package.json`, `pnpm-lock.yaml`                                                                                        | Noémi Voélin                                                  |
| `backend/app/main.py`, `models/`, `netlist/`, `importers/`, `api/`, `mcp/`, `backend/pyproject.toml`, `uv.lock`, `docs/`                               | Damien Bignens                                                |
| `backend/app/engines/`, `backend/vendor/ngspice/`, `backend/app/engines/launcher.py`, `build.ps1`, `backend/pyproject.toml`, `uv.lock`                 | Antoine Bezençon                                              |
| `shared/fixtures/`                                                                                                                                     | Tous (chaque fichier a un producteur)                         |
| `website/`, `docs/`                                                                                                                                    | Noé Guenin                                                    |
| `.github/` (CI, modèles), configs et docs racine (`README.md`, `AGENTS.md`, `CLAUDE.md`), `frontend/package.json`, `pnpm-lock.yaml`, réglages du dépôt | Noé Guenin (gère le dépôt ; changement à annoncer à l'équipe) |
| `frontend/src/api/client.ts`, `App.tsx`, `layout/`, `i18n/`                                                                                            | À coordonner en équipe                                        |
