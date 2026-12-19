"""Write the `.step` examples of the fixtures, simulated by ngspice through POST /api/simulate:

- `shared/fixtures/lowpass_ac/step.json` (the request's `step`: C1 = 100 nF, 159.15 nF,
  330 nF) and `result_step.json` (#608);
- `shared/fixtures/half_wave_rectifier/analysis_temperature.json` (a `.dc` of V1 from 0 to
  5 V), `step_temperature.json` (-20, 27 and 80 °C) and `result_temperature.json` (#611).

Run after a change of the contract or the engine:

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

FIXTURES = BACKEND_DIR.parent / "shared" / "fixtures"

# (circuit, analysis file or None for the circuit's own, analysis written by this script,
#  step file, step, result file)
EXAMPLES = [
    (
        "lowpass_ac",
        None,
        None,
        "step.json",
        {
            "target": "component",
            "component_id": "c3",
            "values": {"kind": "list", "values": [100e-9, 159.15e-9, 330e-9]},
        },
        "result_step.json",
    ),
    (
        "half_wave_rectifier",
        "analysis_temperature.json",
        {"kind": "dc", "source_id": "c1", "start": 0.0, "stop": 5.0, "step": 0.5},
        "step_temperature.json",
        {"target": "temperature", "values": {"kind": "list", "values": [-20.0, 27.0, 80.0]}},
        "result_temperature.json",
    ),
]


def write(path: Path, data: object) -> None:
    content = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    path.write_text(content, encoding="utf-8", newline="\n")


def main() -> None:
    client = TestClient(app)
    for circuit, analysis_name, analysis, step_name, step, result_name in EXAMPLES:
        directory = FIXTURES / circuit
        if analysis is None:
            analysis = json.loads((directory / "analysis.json").read_text(encoding="utf-8"))
        request = {
            "schematic": json.loads((directory / "schematic.json").read_text(encoding="utf-8")),
            "analysis": analysis,
            "step": step,
        }
        response = client.post("/api/simulate", json=request)
        result = response.json()
        if response.status_code != 200:  # a request the contract refuses (422): no `errors`
            raise SystemExit(f"{circuit}: the request was refused: {result}")
        if result["errors"]:
            raise SystemExit(f"{circuit}: the simulation failed: {result['errors']}")
        written = [step_name, result_name]
        if analysis_name is not None:
            write(directory / analysis_name, analysis)
            written.insert(0, analysis_name)
        write(directory / step_name, step)
        write(directory / result_name, result)
        print(f"Written to {directory}: {', '.join(written)} ({len(result['steps'])} steps)")


if __name__ == "__main__":
    main()
