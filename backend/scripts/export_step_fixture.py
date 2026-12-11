"""Write the `.step` example of the fixtures (#608): `shared/fixtures/lowpass_ac/step.json`
(the request's `step`: C1 = 100 nF, 159.15 nF, 330 nF) and `result_step.json` (the answer of
POST /api/simulate, simulated by ngspice). Run after a change of the contract or the engine:

    uv run python scripts/export_step_fixture.py
"""

import json
import os
import sys
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
os.environ["PSICE_MODELS_DIR"] = ""  # the bundled library only

from app.main import app  # noqa: E402

CIRCUIT = BACKEND_DIR.parent / "shared" / "fixtures" / "lowpass_ac"
STEP = {
    "target": "component",
    "component_id": "c3",
    "values": {"kind": "list", "values": [100e-9, 159.15e-9, 330e-9]},
}


def write(name: str, data: object) -> None:
    content = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    (CIRCUIT / name).write_text(content, encoding="utf-8", newline="\n")


def main() -> None:
    request = {
        "schematic": json.loads((CIRCUIT / "schematic.json").read_text(encoding="utf-8")),
        "analysis": json.loads((CIRCUIT / "analysis.json").read_text(encoding="utf-8")),
        "step": STEP,
    }
    result = TestClient(app).post("/api/simulate", json=request).json()
    if result["errors"]:
        raise SystemExit(f"The simulation failed: {result['errors']}")
    write("step.json", STEP)
    write("result_step.json", result)
    print(f"Written to {CIRCUIT}: step.json, result_step.json ({len(result['steps'])} steps)")


if __name__ == "__main__":
    main()
