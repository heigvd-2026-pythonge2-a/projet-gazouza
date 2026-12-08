# Backend — instructions pour les agents IA

Complète le fichier [`AGENTS.md`](../AGENTS.md) à la racine.

## Structure

- `app/main.py` : application FastAPI, routes de simulation (`/api/simulate`,
  `/api/simulate/stream`, `/api/netlist`, `/api/health`).
- `app/api/` : les autres routes (`/api/library`, `/api/import/asc`, `/api/models`).
- `app/models/` : **contrat d'API** (Pydantic). Voir la règle n°1 du fichier racine.
- `app/netlist/` : `Schematic` → `NetlistResult` (fonctions pures, sans I/O).
- `app/importers/` : `.asc` LTspice → `Schematic`.
- `app/engines/` : exécution de ngspice et conversion de sa sortie en `SimulationResult` ;
  `launcher.py` démarre le serveur et ouvre la fenêtre pywebview.
- `app/mcp/` : serveur MCP pour les assistants IA (`uv run python -m app.mcp`).
- `scripts/` : `export_openapi.py` (régénère `shared/openapi.json`), `export_library.py`
  (régénère `shared/fixtures/library.json`).
- `tests/` : pytest. `tests/test_fixtures.py` vérifie que `shared/fixtures/` respecte le contrat.

## Conventions

- Python 3.12, annotations de type partout, `from __future__` inutile.
- Garder la logique métier (netlist, parsing) **pure et testable sans ngspice** ; isoler les
  appels au processus ngspice dans `engines/`.
- Les routes restent fines : elles valident (Pydantic) et délèguent aux modules.
- Les erreurs prévisibles de l'utilisateur (circuit sans masse, valeur invalide…) sont
  renvoyées dans `errors` / `warnings` sous forme de `Diagnostic` (`code`, `message`,
  `targets`, `params`), pas en exception HTTP. Voir `docs/format-schema.md`, section 8.
  `message` est en français ; le frontend traduit à partir de `code` et `params` : un nouveau
  code demande aussi ses textes dans `frontend/src/i18n/locales/` et sa ligne dans
  `website/src/content/docs/guide/erreurs.md`.
- Tests : un test par cas de `shared/fixtures/` (« golden test ») en plus des tests unitaires.
- Les tests qui ont besoin du vrai ngspice sont marqués `@pytest.mark.ngspice`.
