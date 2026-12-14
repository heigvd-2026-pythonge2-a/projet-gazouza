# Audit complet du projet (S11-12, 14 décembre 2026)

Audit de tout le dépôt avant la livraison, fait le 14 décembre 2026 au soir sur `main`
(`af697ab`, après #714). Il fait suite à l'audit du matin même sur `0b3fcf9` (issues #696 à #701) :
il vérifie ce qui en reste, puis cherche ce qui n'y était pas. L'audit ne corrige rien : il propose
une suite pour chaque constat.

## Résumé

Le projet est en bon état pour une livraison : toutes les vérifications de la CI passent en local,
la couverture est haute (96 % backend, 94 % des lignes frontend), aucune dépendance n'a de
vulnérabilité connue, et les entrées de l'utilisateur sont bien filtrées avant d'arriver à ngspice.
Toutes les exigences « Indispensable » et « Important » du cahier des charges sont présentes.

Il reste surtout **le suivi de l'audit précédent** : #699 (courbes) n'a encore aucune PR, et la PR
#703 (moteur, #696) attend une correction bloquante. Les nouveaux constats sont moins graves ;
les deux plus importants touchent la livraison elle-même :

| # | Gravité | Constat | Module | Propriétaire |
|---|---|---|---|---|
| N1 | Important | La release téléchargeable (`v0.6.0`, 8 décembre) a 100 PR de retard sur `main`, dont les correctifs de sécurité de #704 et #708 | release | Antoine, Noé |
| N2 | Important | L'application livrée n'écrit aucun journal : une erreur pendant la démo ne laisse aucune trace | `engines/launcher.py`, `build.ps1` | Antoine |
| N3 | Moyen | 58 % des PR fusionnées n'ont été relues par personne d'autre, alors que le cahier des charges demande une relecture par fusion | dépôt | équipe |
| N4 | Moyen | Une formule de source B hors domaine (`1/0`, `ln(0)`) donne 10³² V sans aucun avertissement ; `sqrt(-1)` donne une erreur de convergence | `netlist/`, `engines/` | Damien, Antoine |
| N5 | Mineur | Aucun contrôle d'empreinte des binaires ngspice versionnés | `vendor/ngspice/` | Antoine |
| N6 | Mineur | Un seul fichier JavaScript de 1,16 Mo (avertissement de Vite) | `frontend/vite.config.ts` | à coordonner |
| N7 | Mineur | Quatre fichiers du frontend sous 71 % de couverture, dont la traduction des erreurs | `editor/`, `plot/`, `i18n/` | Noé, Noémi |
| N8 | Mineur | Plusieurs identités git par personne : les statistiques de contribution du rapport seront fausses | dépôt | Noé |
| N9 | À vérifier | Six champs ou menus retirent le contour de focus, peut-être sans repère visible à la place | `editor/`, `plot/` | Noé, Noémi |

## 1. Vérifications automatiques

Toutes lancées en local sur `af697ab` (Windows 11, Python 3.12, Node 24), comme la CI.

| Vérification | Résultat |
|---|---|
| Backend : `uv sync --frozen`, `ruff check`, `ruff format --check` | OK |
| Backend : `pytest` avec couverture | OK : 2 155 tests, **96 %** (7 430 instructions, 276 non couvertes), 43 s |
| Contrat : `export_openapi.py` puis `git diff shared/openapi.json` | OK : contrat à jour |
| Frontend : `pnpm lint`, `prettier --check` | OK |
| Frontend : `pnpm test:coverage` | OK : 1 282 tests ; lignes 93,9 %, instructions 92,0 %, fonctions 93,8 %, branches 84,2 % |
| Frontend : `pnpm build` (`tsc -b` + Vite) | OK, avec l'avertissement de taille de N6 |
| Frontend : `pnpm gen:api` puis `git diff schema.gen.ts` | OK : types à jour |
| Site : `pnpm build`, `prettier --check` | OK : 25 pages ; deux avertissements sans effet (voir 5.3) |
| `pnpm audit` (frontend et site) | Aucune vulnérabilité connue |
| Marqueurs de dette (`TODO`, `FIXME`, `@ts-ignore`, `any`, `noqa`) | 0 ; 4 `eslint-disable`, 2 `type: ignore` |

Fichiers backend les moins couverts : `engines/noise.py` 87 %, `mcp/__main__.py` 88 %,
`engines/sweep.py` 90 %, `engines/memory.py` 92 %, `engines/launcher.py` 93 %,
`engines/temperature.py` 93 %. Aucun n'est un risque : le plancher de 80 % de la CI est loin.

## 2. Suivi de l'audit du matin (`0b3fcf9`)

| Issue | Domaine | État au 14 décembre |
|---|---|---|
| #698 | Éditeur et store | **Fermée** par #702. Vérifié dans le code : arrêt de la simulation à l'ouverture d'un document, garde `__proto__` et limites dans `fileFormat.ts`, `aria-label` du canvas, `formatSI` sur `NaN`. |
| #700 | CI, dépôt, documentation | **Fermée** par #714. Vérifié : `release.yml` contrôle SemVer, la présence du tag sur `main` et « CI OK » avant de publier. |
| #697 | Backend, netlist, import, MCP | **Presque finie** : #704 à #709 fusionnées. Reste : `.model` sur plusieurs lignes dans un fichier de modèles (PR #710, à relire) et la progression pendant un `.step` (`on_progress` dans `engines/sweep.py`, Antoine). |
| #696 | Moteur ngspice, packaging | **En cours, PR #703** (changements demandés). Point bloquant de la relecture : `--exclude-module bottle` empêche `Psice.exe` de démarrer. Sur `main`, `SPICE_SCRIPTS` hérité de l'environnement est toujours suivi (`runner.py:1869`), et les six code-models XSPICE inutiles (dont `table.cm`, GPL) sont toujours livrés. |
| #701 | Fichiers partagés | **Ouverte.** Fait : la démo en ligne sert le balayage `lowpass_ac` (#711). Reste : licences tierces (P0, lié à #703), `<PlotPanel />` démonté pendant une simulation (`App.tsx:310` ; les équations sont dans l'état local du panneau, `PlotPanel.tsx:728`, et sont perdues), `saveLayout` appelé à chaque mouvement d'un séparateur (`Splitter.tsx:61` appelle `onChange` à chaque `pointermove`, puis `App.tsx:97`), `formatByteSize` en français. |
| #699 | Courbes, mesures, FFT | **Ouverte, aucune PR.** Aucun commit n'a touché `plot/` depuis `0b3fcf9` : tous les points sont encore là, par exemple `csvCell` qui ne neutralise pas les formules (`plotData.ts:2468`) ou « sur : » en dur (`TranChart.tsx:408`). C'est le plus gros reste avant la livraison. |

Les issues de l'audit de performance du 3 décembre (#497 à #505, voir
[`audit-frontend.md`](audit-frontend.md)) sont toutes fermées.

## 3. Nouveaux constats

### N1 — La release publiée a 100 PR de retard (Important)

La dernière release est `v0.6.0`, du 8 décembre. Depuis, `main` a reçu 209 commits et 100 PR, dont
les correctifs de sécurité de #704 (commande `shell` refusée dans les fichiers de modèles), de #708
(taille des requêtes et nombre de simulations limités) et les correctifs de l'éditeur de #702. Le
lien « Télécharger » du README et du site pointe toujours vers `v0.6.0`.

**Suite proposée** : une fois #703 corrigée et fusionnée, lancer le workflow « Application
Windows » à la main (il construit et teste le zip sans rien publier), puis, avec l'accord de
l'équipe, poser un tag `v0.7.0` (ou `v1.0.0-rc.1`) pour la version de démonstration.

### N2 — Aucun journal dans l'application livrée (Important)

`build.ps1` construit `Psice.exe` avec `--windowed` : il n'y a ni console ni `sys.stderr`. Aucun
module de `backend/app` ne configure `logging` (seul le serveur MCP le fait, vers `stderr`). Tous
les `logger.warning` et `logger.exception` du launcher et de `main.py` (par exemple « Simulation
failed unexpectedly », `main.py:235`) sont donc perdus : si l'application plante pendant la démo ou
chez un étudiant, il n'y a rien à lire.

**Suite proposée** : dans `launch()`, ajouter un `RotatingFileHandler` vers
`%LOCALAPPDATA%\Psice\logs\psice.log` (quelques centaines de ko, niveau `WARNING`), et citer ce
fichier dans le message d'erreur de démarrage et dans la page « Installation » du site.

### N3 — Relecture des fusions (Moyen)

Le cahier des charges (section 5) demande que « chaque fusion [soit] relue par un autre membre ».
Le ruleset `hgc-protect` de `main` exige une PR et « CI OK », mais 0 approbation : c'est une
décision d'équipe. Sur les 132 dernières PR fusionnées écrites par l'équipe (hors Dependabot), 55
ont reçu une relecture d'un autre membre ; 77 (58 %) n'en ont reçu aucune.

**Suite proposée** : soit exiger une approbation sur `main` jusqu'à la livraison, soit expliquer
l'écart dans le rapport (#117), par exemple : CI obligatoire avec 96 % de couverture, relecture
réservée aux PR qui touchent le module d'un autre.

### N4 — Formules de source B hors domaine (Moyen)

Les formules sont bien filtrées (voir 5.1), mais ngspice remplace une valeur infinie par une
valeur énorme sans le dire. Mesuré sur le diviseur de `shared/fixtures/divider_op/` avec R2
remplacée par une source B :

| Formule | Résultat dans Psice |
|---|---|
| `1/0` | `v(out)` = 1·10³² V, aucune erreur ni avertissement (`.op` et `.tran`) |
| `ln(0)` | `v(out)` = −1·10⁹⁹ V, aucune erreur ni avertissement |
| `sqrt(-1)`, `1e308*10` | `NO_CONVERGENCE` : le message parle de convergence, pas de la formule |

Un débutant lit ces valeurs comme un vrai résultat.

**Suite proposée** : un avertissement quand une trace atteint |x| ≥ 10³⁰ (« valeur aberrante, une
formule divise peut-être par zéro »), et une phrase de plus dans `NO_CONVERGENCE` quand le circuit
contient une source B. Nouveau code éventuel : textes dans `i18n/locales/` et ligne dans
`guide/erreurs.md`. À suivre dans une issue à part : #614 (sources B) va être fermée par #713.

### N5 — Pas de contrôle d'empreinte des binaires ngspice (Mineur)

`backend/vendor/ngspice/README.md` donne l'empreinte de l'archive SourceForge, mais pas celle des
13 fichiers gardés, et aucun test ne les vérifie. Un `ngspice_con.exe` remplacé dans une PR passerait
inaperçu (un diff binaire ne se relit pas).

**Suite proposée** : un fichier `SHA256SUMS` dans `vendor/ngspice/` et un test pytest qui le
compare aux fichiers. À faire après le retrait des code-models de #703, qui change la liste.

### N6 — Un seul fichier JavaScript de 1,16 Mo (Mineur)

`pnpm build` produit `index-*.js` de 1 161 ko (346 ko compressé) et Vite avertit au-delà de
1 000 ko. Pour l'application locale, l'effet est faible ; pour la démo en ligne du site, c'est le
temps de premier affichage.

**Suite proposée** : charger plus tard ce qui ne sert pas au premier écran (fenêtre Paramètres,
export d'image, FFT), ou fixer `build.chunkSizeWarningLimit` en connaissance de cause. Pas urgent.

### N7 — Fichiers du frontend peu couverts (Mineur)

| Fichier | Instructions couvertes |
|---|---|
| `editor/FreeText.tsx` | 54 % |
| `editor/DiagnosticHalos.tsx` | 57 % |
| `i18n/diagnostics.ts` | 64 % |
| `plot/FftChart.tsx` | 70 % |

`i18n/diagnostics.ts` traduit les messages d'erreur à partir de `code` et `params` : une régression
y montre un message faux à l'utilisateur sans faire échouer aucun test.

**Suite proposée** : un test qui parcourt tous les codes et variantes connus (en français et en
anglais) et vérifie qu'aucun ne retombe sur le message brut du backend.

### N8 — Plusieurs identités git par personne (Mineur)

`git shortlog -sn` compte séparément « Noé Guenin », « Guenin04 » et « guenin04 », ou « Damien
Bignens » et « Bignensdamien ». Les chiffres de contribution du rapport (#117) seraient faux.

**Suite proposée** : un fichier `.mailmap` à la racine, rempli par chaque membre pour ses propres
identités.

### N9 — Contour de focus (à vérifier)

Six éléments mettent `outline: "none"` (`editor/ContextMenu.tsx:131` et `:179`,
`editor/Inspector.tsx:44`, `editor/Toolbar.tsx:311`, `editor/ValuePopover.tsx:188`,
`plot/TranChart.tsx:118`) et le projet n'a aucun style `:focus-visible`. Certains
ont un autre repère (le fond du bouton d'exemple de `Toolbar.tsx` change au focus). Pas vérifié à
la main : à tester au clavier (Tab) dans l'inspecteur et le menu contextuel.

## 4. Conformité au cahier des charges

| Exigence (section 4) | Priorité | État | Où |
|---|---|---|---|
| Éditeur : placer, tourner, relier, grille, zoom | Indispensable | Fait | `editor/`, `store/` |
| Simulation `.op` et `.tran` | Indispensable | Fait | `engines/runner.py`, fixtures `divider_op`, `rc_tran` |
| Tensions de nœuds, courants de branches, sonde au clic | Indispensable | Fait | `store/operatingPoint.ts`, `store/probes.ts` |
| Courbes (zoom, curseurs), sauvegarde et ouverture JSON | Indispensable | Fait | `plot/`, `store/fileFormat.ts` (`.psice` v2) |
| Import `.asc` des composants du périmètre | Important | Fait | `importers/asc.py` |
| Mesures : crête, moyenne, temps de montée | Important | Fait (justesse : #699) | `plot/plotData.ts` |
| Export : PNG, CSV, netlist | Important | Fait (CSV : injection de formules, #699) | `editor/fileActions.ts`, `plot/` |
| `.ac` avec choix de la source d'entrée | Important | Fait | `AcAnalysis.input_source_id` |
| Balayage DC | Important | Fait | fixture `loaded_divider_dc` |
| Animation du courant ; annuler / rétablir | Important | Fait (historique limité à 100 pas) | `editor/CurrentLayer.tsx`, `store/history.ts` |
| FFT | Bonus | Fait | `plot/fft.ts` |

| Périmètre et contraintes (sections 3 et 5) | État |
|---|---|
| Composants : R, C, L ; sources DC, PULSE, SIN, AC ; diodes de signal, de redressement, Zener, LED ; ampli-op idéal et réels ; BJT NPN/PNP ; MOSFET canal N | Tout présent (et plus : PMOS, PWL, sources commandées, transformateur, interrupteurs) |
| Bibliothèque JSON extensible sans toucher au code | Oui : fichiers de modèles de l'utilisateur dans `%APPDATA%\Psice\models` |
| Symboles CEI 60617 | Oui : résistance rectangulaire, enveloppe des transistors, Zener (`store/library.ts`) |
| ngspice embarqué, hors ligne | Oui : aucune ressource externe chargée par l'application |
| Windows 10 et 11 | À confirmer : WebView2 n'est pas installé d'office sur tous les Windows 10 ; vérification au démarrage dans #703 |
| CI : pytest et couverture à chaque PR, fusion seulement si les tests passent | Oui (« CI OK » obligatoire, plancher de 80 %) |
| Chaque fusion relue par un autre membre | **Non** : voir N3 |
| Livrables : application zippée, rapport, démo | Zip publié mais ancien (N1) ; #117 et #118 ouvertes |

## 5. Ce qui va bien

### 5.1 Sécurité

- **Serveur local** : il n'écoute que sur `127.0.0.1` ; `TrustedHostMiddleware` refuse tout autre
  en-tête `Host` (pas de DNS rebinding) ; aucun en-tête CORS. Un site ouvert dans le navigateur ne
  peut pas installer de fichier de modèles : les seules requêtes qu'il peut envoyer sans demande
  préalable CORS (sans `Content-Type`, `text/plain`, formulaire, `multipart`) reçoivent une 422 et
  n'écrivent rien, et un autre `Host` reçoit une 400 (essayé).
- **Injection SPICE** : essayée sur les noms d'étiquettes, les valeurs et les formules de source B
  (retour à la ligne, `\r`, `;`, `{}`, `$`, `'`, `.control`, `shell`) : tout est refusé avec un
  diagnostic clair, toujours en HTTP 200. Le moteur revérifie la netlist complète
  (`validate_netlist_safety`) : `.include`, `.lib`, `.control`, `shell` et les éléments `A` sont
  refusés une seconde fois.
- **Fichiers de modèles** : ASCII imprimable seulement, une seule directive `.model` ou un bloc
  `.subckt`, nom de fichier nettoyé (pas de dossier, noms Windows réservés), taille limitée,
  écriture sous verrou.
- **Serveur MCP** : lecture seule, par extension de fichier, avec taille maximale.
- **Ouverture de fichier par une deuxième instance** : jeton aléatoire comparé en temps constant.

### 5.2 Qualité et outillage

- Tests nombreux et rapides (3 437 au total, moins d'une minute), y compris avec le vrai ngspice :
  le job backend tourne sur `windows-latest`.
- Contrat d'API vérifié des deux côtés par la CI (`openapi.json`, `schema.gen.ts`).
- TypeScript `strict` avec `noUncheckedIndexedAccess` ; ruff ; Prettier ; pre-commit qui reprend la CI.
- Actions épinglées par SHA, Dependabot sur les quatre écosystèmes, `release.yml` protégé.
- Travail de l'utilisateur protégé : récupération après fermeture (#274), confirmation avant de
  fermer avec des modifications, enregistrement par l'API File System Access.

### 5.3 Bruit sans effet

- Site : « The collection "i18n" does not exist » et « Could not render `/404` » sont des
  avertissements de Starlight ; la page 404 personnalisée est bien construite (« Circuit ouvert »
  est dans `dist/404.html`).
- Dépendances un peu en retard (fastapi 0.168, uvicorn 0.57, petites versions de vitest, eslint,
  jsdom) : Dependabot s'en charge. TypeScript 7 est une version majeure : à garder pour après la
  livraison.

## 6. Ordre proposé d'ici la livraison (25 janvier 2027)

1. Corriger et fusionner #703 (moteur), puis les licences de #701 qui en dépendent.
2. Traiter #699 (courbes) : c'est le plus gros reste, sans PR à ce jour.
3. Ajouter le journal de N2, puis construire et publier une release candidate (N1).
4. Fin de #697 (#710, progression du `.step`) et de #701 (`PlotPanel`, `saveLayout`).
5. N4, N7, N5, N8 selon le temps ; décider N3 avant d'écrire le rapport.

## Méthode

- **Vérifications** : les commandes de la section « Commandes » d'[`AGENTS.md`](../AGENTS.md),
  plus `pnpm audit`, `pnpm outdated` et `uv tree --outdated`.
- **Suivi** : chaque case non cochée de #696, #699 et #701 a été recherchée dans le code actuel ;
  l'état des PR vient de `gh pr view`.
- **Essais dynamiques** : requêtes envoyées à l'application FastAPI (et à celle du launcher, avec
  son filtrage d'hôte) par le `TestClient` de Starlette, avec `PSICE_MODELS_DIR` vers un dossier
  temporaire, sur le circuit `shared/fixtures/divider_op/` modifié (étiquette, valeur de R1, R2
  remplacée par une source B), avec le vrai ngspice.
- **Relecture** : `main.py`, `api/`, `netlist/library.py`, la validation de netlist de
  `engines/runner.py`, le launcher (serveur, jeton, journalisation), `api/client.ts`, les workflows
  et `build.ps1`.
- **Processus** : ruleset de `main` et relectures des 150 dernières PR fusionnées (`gh api`,
  `gh pr list`).

Pas couvert en profondeur : le contenu de `store/document.ts` et `plot/` au-delà de #698 et #699,
l'accessibilité au clavier de l'éditeur (N9), et les performances (mesurées le 3 décembre, voir
[`audit-frontend.md`](audit-frontend.md) et #495).
