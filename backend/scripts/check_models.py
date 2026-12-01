"""Check model files (#416) before putting them in the model folder.

A model file adds choices to the 'model' list of a component of the library (real op-amp,
transistor, diode...). Usage, in backend/:

    uv run python scripts/check_models.py my_models.json [other.json ...]

Each file is checked against the bundled library, with the rules used when Psice starts. Exit
code 0 if every file is accepted, 1 otherwise. The messages are meant to be pasted back to
Claude as they are when a file is refused.
"""

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from app.netlist.library import (  # noqa: E402
    add_models,
    load_library,
    read_model_file,
    user_models_dir,
)


def check(paths: list[Path]) -> bool:
    library = load_library()
    accepted = True
    for path in paths:
        try:
            model_file = read_model_file(path)
            add_models(library, model_file, path.name)
        except ValueError as error:
            print(f"REFUSÉ  {error}")
            accepted = False
            continue
        label = library[model_file.type].label
        names = ", ".join(entry.value for entry in model_file.models)
        print(f"OK      {path.name} : {names} -> liste « Modèle » de « {label} »")
    return accepted


def main() -> None:
    paths = [Path(arg) for arg in sys.argv[1:]]
    if not paths:
        print(__doc__)
        sys.exit(2)
    accepted = check(paths)
    folder = user_models_dir()
    if accepted and folder is not None:
        print(f"\nÀ copier dans {folder}, puis redémarrer Psice.")
    sys.exit(0 if accepted else 1)


if __name__ == "__main__":
    main()
