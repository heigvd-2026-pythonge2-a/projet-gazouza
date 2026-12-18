<p align="center">
  <img src="docs/images/psice-logo.png" alt="Logo Psice : un P dont la patte se termine par une borne de circuit" width="480">
</p>

# Psice 

[![CI](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/actions/workflows/ci.yml)
[![Couverture](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/raw/badges/coverage.svg)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/actions/workflows/ci.yml)
[![Issues ouvertes](https://img.shields.io/github/issues-search/heigvd-2026-pythonge2-a/projet-gazouza?query=is%3Aissue%20is%3Aopen&label=issues%20ouvertes&color=0366d6)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/issues)
![Licence MIT](https://img.shields.io/badge/licence-MIT-blue)
![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-3776ab?logo=python&logoColor=white)
![React + TypeScript](https://img.shields.io/badge/React-TypeScript-3178c6?logo=typescript&logoColor=white)
![ngspice](https://img.shields.io/badge/moteur-ngspice-555)
![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4)

**Jalons :**
[![S1-2](https://img.shields.io/github/milestones/progress-percent/heigvd-2026-pythonge2-a/projet-gazouza/1?label=S1-2)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/milestone/1)
[![S3-5](https://img.shields.io/github/milestones/progress-percent/heigvd-2026-pythonge2-a/projet-gazouza/2?label=S3-5)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/milestone/2)
[![S6-8](https://img.shields.io/github/milestones/progress-percent/heigvd-2026-pythonge2-a/projet-gazouza/3?label=S6-8)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/milestone/3)
[![S9-10](https://img.shields.io/github/milestones/progress-percent/heigvd-2026-pythonge2-a/projet-gazouza/4?label=S9-10)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/milestone/4)
[![S11-12](https://img.shields.io/github/milestones/progress-percent/heigvd-2026-pythonge2-a/projet-gazouza/5?label=S11-12)](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/milestone/5)

Simulateur de circuits électroniques inspiré de LTspice, avec une interface moderne
et ngspice comme moteur de simulation.

Projet de groupe de 2ᵉ année — HEIG-VD.

- **Télécharger** : [`Psice.zip`](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/releases/latest/download/Psice.zip)
  (dernière [release](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/releases)),
  à extraire puis lancer `Psice.exe`, sans installation.
- **Documentation et démo en ligne** : [le site de Psice](https://heigvd-2026-pythonge2-a.github.io/projet-gazouza/).

---

## Objectifs

- Dessiner un schéma électronique dans un éditeur graphique (composants, fils, masse).
- Simuler le circuit avec **ngspice** sans taper de directive : point de fonctionnement (`.op`),
  temporelle (`.tran`), fréquentielle (`.ac`, Bode) et balayage DC (`.dc`).
- Afficher les résultats avec une **sonde interactive** : cliquer sur un fil affiche sa tension,
  cliquer sur un composant affiche son courant.
- Livrer une **application Windows** lançable d'un double-clic, sans installation.

### Fonctionnalités

| Priorité | Fonctionnalité | État |
|---|---|---|
| MVP | Éditeur de schéma : placement, rotation, fils, grille, zoom | Fait |
| MVP | Composants de base : R, C, L, sources de tension et de courant (DC, PULSE, SIN), masse | Fait |
| MVP | Génération de netlist SPICE et simulation via ngspice | Fait |
| MVP | Visualiseur de courbes avec sonde interactive | Fait |
| MVP | Sauvegarde et ouverture des schémas (fichiers `.psice`) | Fait |
| Important | Diodes, amplis-op, transistors (BJT, MOSFET), modèles `.model` / `.subckt` | Fait |
| Important | Analyses AC (diagramme de Bode) et DC | Fait |
| Important | Balayage de paramètres (`.step`), y compris en température | Fait |
| Important | Animation du courant sur le schéma, annuler / rétablir, copier-coller | Fait |
| Important | Import des schémas LTspice (.asc) (restreint aux composants supportés du périmètre) | Fait |
| Important | Mesures sur les courbes (crête, moyenne, temps de montée) et export (PNG, CSV, netlist) | Fait |
| Bonus | FFT d'une courbe temporelle | Fait |

En plus du cahier des charges : sonde de puissance et différence de deux points, équations de
courbes, paramètres de schéma (`.param`) et valeurs en formule, retard de groupe et diagramme
de Nyquist, écoute d'une courbe, modèles réels des composants des labos, sources commandées,
sources à formule, transformateur, sources point par point (PWL), interrupteurs, textes libres,
interface en français ou en anglais, et un serveur MCP pour les assistants IA. La fonction de transfert (`.tf`) et le bruit (`.noise`) sont déjà
dans le moteur et l'API ; leurs fenêtres dans l'éditeur sont en cours. Le détail est dans le
[guide d'utilisation](https://heigvd-2026-pythonge2-a.github.io/projet-gazouza/guide/editeur/).

---

## Architecture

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

- Le **frontend** ne fait que l'affichage et l'édition. Toute la logique de simulation est dans le backend.
- Le **contrat d'API** (format du schéma et résultats) est défini en Python avec Pydantic.
  Les types TypeScript du front sont générés à partir du schéma OpenAPI de FastAPI
  (`openapi-typescript`), pour que les deux côtés restent synchronisés.
- Tout tourne **en local** : aucun hébergement nécessaire.

Le détail (trajet d'une simulation, principes) est sur la page
[Architecture](https://heigvd-2026-pythonge2-a.github.io/projet-gazouza/developpeurs/architecture/)
du site.

### Stack technique

| Partie | Technologies |
|---|---|
| Frontend | React, TypeScript, Vite, Konva, uPlot, Zustand (géré avec **pnpm**) |
| Backend | Python 3.12+, FastAPI, Pydantic (géré avec **uv**) |
| Simulation | ngspice 47 (binaires Windows inclus dans le projet) |
| Application | pywebview (fenêtre native), PyInstaller (packaging) |
| Qualité | pytest, vitest, ruff, ESLint, Prettier, GitHub Actions |
| Site web | Astro + Starlight, publié sur GitHub Pages |

---

## Structure du repo

```
projet-gazouza/
├── backend/
│   ├── app/
│   │   ├── main.py          application FastAPI, routes de simulation
│   │   ├── api/             autres routes (bibliothèque, import, fichiers de modèles)
│   │   ├── models/          modèles Pydantic (contrat d'API)
│   │   ├── netlist/         génération de netlist SPICE, bibliothèque de composants
│   │   ├── importers/       import .asc LTspice
│   │   ├── engines/         intégration ngspice
│   │   │   └── launcher.py  démarre le serveur et ouvre la fenêtre
│   │   └── mcp/             serveur MCP pour les assistants IA
│   ├── vendor/ngspice/      binaires ngspice Windows
│   ├── scripts/             export du contrat (openapi.json), de la bibliothèque et de
│   │                        fixtures, vérification des fichiers de modèles
│   ├── tests/
│   ├── pyproject.toml
│   └── uv.lock
├── frontend/
│   ├── src/
│   │   ├── editor/          éditeur de schéma
│   │   ├── plot/            courbes et sondes
│   │   ├── store/           état de l'application, annuler/rétablir
│   │   ├── layout/          disposition des panneaux, fenêtre Paramètres
│   │   ├── i18n/            traductions (fr, en)
│   │   └── api/             client vers le backend
│   ├── package.json
│   └── pnpm-lock.yaml
├── shared/
│   ├── openapi.json         contrat d'API exporté (généré)
│   └── fixtures/            circuits de référence partagés front/back
├── website/                 site web et documentation (Astro Starlight)
├── docs/                    documents de conception (format de schéma, exemples, logo)
├── assets/                  sources du logo, icônes, fichiers Windows du build
├── AGENTS.md                instructions pour les assistants IA (+ CLAUDE.md)
├── build.ps1                build complet → application Windows
└── README.md
```

---

## Développement

### Prérequis

- Windows 10 ou 11
- Python 3.12+ & **uv** (`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`)
- Node.js 22.12+ & **pnpm** (`corepack enable` : la version est fixée dans `frontend/package.json`)
- ngspice (binaires Windows inclus dans `backend/vendor/ngspice/`)

### Lancer en mode développement

```powershell
# Terminal 1 — backend
cd backend
uv sync
uv run uvicorn app.main:app --reload

# Terminal 2 — frontend
cd frontend
pnpm install
pnpm dev

# Optionnel : site web / documentation (Astro Starlight)
cd website
pnpm install
pnpm dev
```

Puis ouvrir http://localhost:5173.

Pour ouvrir l'application dans la fenêtre bureau (`pywebview`) avec le frontend compilé (`frontend/dist`) — le launcher démarre alors lui-même le serveur backend local :

```powershell
cd frontend
pnpm build

cd ../backend
uv run python -m app.engines.launcher
```

Le serveur MCP, qui donne aux assistants IA des outils pour lire et simuler des schémas Psice
(voir la page [Serveur MCP](https://heigvd-2026-pythonge2-a.github.io/projet-gazouza/developpeurs/serveur-mcp/)),
se lance avec `uv run python -m app.mcp` dans `backend/`.

Pour utiliser la fenêtre bureau avec le serveur de développement Vite (rechargement à chaud), démarrer d'abord les deux serveurs ci-dessus (`uv run uvicorn app.main:app --reload` sur le port `8000` et `pnpm dev` sur le port `5173`), puis lancer dans un troisième terminal :

```powershell
cd backend
uv run python -m app.engines.launcher --dev-url http://127.0.0.1:5173
```

> Avec `--dev-url http://127.0.0.1:5173`, le launcher ne démarre pas de serveur backend : `uv run uvicorn app.main:app --reload` (port `8000`) et `pnpm dev` (port `5173`) doivent tourner en parallèle.

### Vérifications avant commit

Une fois par clone, activer les hooks (ruff et Prettier lancés automatiquement à chaque commit) :

```powershell
cd backend
uv run pre-commit install
```

```powershell
cd backend
uv run pytest                                      # tests + fixtures du contrat (80 % de couverture)
uv run ruff check --fix . ; uv run ruff format .   # lint + formatage
cd ../frontend
pnpm test                         # tests unitaires (vitest)
pnpm test:coverage                # tests + taux de couverture
pnpm lint ; pnpm format           # lint + formatage
pnpm build                        # vérification de types + build
cd ../website
pnpm format ; pnpm build          # formatage + build du site
```

### Modifier le contrat d'API

Le contrat est défini dans `backend/app/models/`. Après une modification :

```powershell
cd backend
uv run python scripts/export_openapi.py   # → shared/openapi.json
cd ../frontend
pnpm gen:api                              # → src/api/schema.gen.ts
```

La CI échoue si l'un de ces fichiers générés n'est pas à jour. Les règles de travail
(propriété des modules, contrat, conventions) sont dans [AGENTS.md](AGENTS.md).

---

## Build de l'application Windows

```powershell
.\build.ps1
```

Le script :
1. compile le frontend (`pnpm build`) ;
2. copie le résultat dans le backend ;
3. lance PyInstaller avec ngspice et le front inclus (`uv run pyinstaller ...`).

Résultat : `dist/Psice/Psice.exe` et l'archive `dist/Psice.zip`. Aucune installation n'est
nécessaire sur la machine cible. Avec `-Verify`, le script extrait aussi le zip et lance
`Psice.exe --self-check` depuis le dossier extrait.

Le workflow [`release.yml`](.github/workflows/release.yml) fait le même build sur GitHub : lancé à
la main pour tester, ou sur un tag `vX.Y.Z` pour publier `Psice.zip` dans une
[release](https://github.com/heigvd-2026-pythonge2-a/projet-gazouza/releases) (règles dans
[AGENTS.md](AGENTS.md#conventions)).

> Au premier lancement, Windows SmartScreen peut afficher un avertissement car l'exécutable
> n'est pas signé : cliquer sur « Informations complémentaires » puis « Exécuter quand même ».

---

## Organisation

4 personnes, environ 90 h chacune.

- **Antoine Bezençon** (chef de projet)
- Damien Bignens
- Noé Guenin 
- Noémi Voélin

| Rôle | Responsabilité | Personne |
|---|---|---|
| Éditeur de schéma | Canvas, placement, fils, sélection, zoom, annuler/rétablir | Noé Guenin |
| Courbes et sondes | Visualiseur, sonde interactive, curseurs, mesures | Noémi Voélin |
| Bibliothèque et netlist | Composants, modèles SPICE, génération de netlist, import `.asc`, API | Damien Bignens |
| Simulation | Intégration ngspice, analyses, packaging | **Antoine Bezençon** |
| Site web et dépôt | Site de documentation (`website/`), CI, réglages GitHub (labels, milestones, règles) | Noé Guenin |

### Jalons

| Semaines | Objectif | État |
|---|---|---|
| S1–2 | Repo, CI, contrat d'API, ngspice validé sur toutes les machines, prototype netlist → courbe | Terminé |
| S3–5 | Éditeur basique de bout en bout : dessiner un circuit RC et le simuler | Terminé |
| S6–8 | Analyses AC et DC, sonde interactive, diodes, amplis-op et transistors, sauvegarde | Terminé |
| S9–10 | Import `.asc`, annuler/rétablir, mesures et export | Terminé |
| S11–12 | Tests, stabilisation, build final, rapport et démo | En cours |

Chaque jalon est une [milestone GitHub](../../milestones) (`S1-2 : Fondations`,
`S3-5 : Éditeur de bout en bout`, `S6-8 : Analyses et sauvegarde`,
`S9-10 : Import, annuler et mesures`, `S11-12 : Stabilisation et livraison`). Toute issue et
toute PR est rattachée à la milestone du jalon dont elle fait avancer l'objectif ; une PR
reprend celle de l'issue qu'elle ferme. Le pourcentage d'une milestone ne compte que les
issues et PR rattachées : chaque tâche prévue d'un jalon doit donc avoir son issue dès le
début du jalon. Avant de commencer une tâche, on cherche l'issue ouverte qui la couvre et on la
ferme depuis la PR plutôt que d'en créer une nouvelle.

### Issues et labels

Les tâches sont suivies dans GitHub Issues. Chaque issue (et chaque PR) porte en principe un
label `type:` et un label `area:`, plus éventuellement un label `prio:` ou `status:`. Elle est
aussi assignée dès sa création à qui fera le travail, par défaut le propriétaire du module
concerné (voir [AGENTS.md](AGENTS.md)).

| Famille | Labels | Usage |
|---|---|---|
| `type:` | `bug`, `feat`, `docs`, `test`, `chore`, `question` | Nature du travail (alignée sur les Conventional Commits ; `chore` couvre aussi CI, dépendances et refactor) |
| `area:` | `editor`, `plot`, `backend`, `engine`, `fixtures`, `shared` | Module concerné, donc son propriétaire (voir le tableau ci-dessus et [AGENTS.md](AGENTS.md)) ; `shared` = fichiers à coordonner en équipe |
| `area:` | `contract` | Modification du contrat d'API (`backend/app/models/`) : PR dédiée, relue par les modules qui le consomment |
| `prio:` | `haute`, `basse` | `haute` = bloque une démo ou d'autres modules. Sans label `prio:`, la priorité est normale |
| `status:` | `bloqué`, `à discuter`, `abandonné` | Attend autre chose, demande une décision d'équipe, ou ne sera pas traité (doublon, invalide, hors périmètre) |

Des modèles guident la rédaction (dossier [`.github/`](.github/)) :

- **Issues** : Bug, Fonctionnalité, Contrat d'API, Tâche technique (docs, tests, chore) et
  Question, proposés au moment de créer une issue. Ils posent le label `type:` ; le label
  `area:` est à ajouter à la main, car GitHub ne sait pas le déduire du formulaire.
- **PR** : [`pull_request_template.md`](.github/pull_request_template.md) pré-remplit la
  description (résumé, issue liée, module touché, comment tester, checklist de relecture).

---

## Licence

Ce projet est distribué sous les termes de la **licence MIT**. Voir le fichier [LICENSE](LICENSE) pour plus de détails.

### Logiciels tiers et dépendances

Psice intègre ou utilise des composants externes soumis à leurs propres licences (détails dans [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)) :
- **ngspice** (inclus dans les binaires Windows) : distribué principalement sous licence **BSD 3-Clause**, avec des sous-composants et DLL sous **LGPL v2 / LGPL v2.1+** (`KLU`, `numparam`, `sndfile.dll`), **MPL-2.0** (`osdi`), **BSD 2-Clause** (`samplerate.dll`), **Apache-2.0 avec exception LLVM** (`libomp140`) et domaine public (`spice2poly.cm`). Les code-models inutilisés (dont `table.cm` sous GPL v2+) sont exclus du build Windows (`build.ps1`). Les mentions de copyright et les termes de licence doivent être conservés lors de la distribution.
- **Dépendances logicielles** : les bibliothèques tierces Python et Node.js (`FastAPI`, `Pydantic`, `Uvicorn`, `Starlette`, `Click`, `pywebview`, `pythonnet`, `clr-loader`, `OpenSSL`, `certifi`, `Microsoft.Web.WebView2`, `React`, `Konva`, `uPlot`, `Zustand`, etc.) sont régies par leurs licences respectives (MIT, BSD 3-Clause, Apache-2.0, MPL-2.0, licence SDK Microsoft WebView2).
- **Logo** : le dessin du logo est sous licence MIT, à l'exception des contours des lettres « sice » issus de **Segoe UI Semibold** (Microsoft, utilisés uniquement pour le logo ; la police n'est pas distribuée).