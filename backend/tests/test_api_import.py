"""POST /api/import/asc (#224): partial import, diagnostics instead of HTTP errors."""

import ast
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import ImportResult

client = TestClient(app)
FIXTURES_DIR = Path(__file__).resolve().parents[2] / "shared" / "fixtures"
ASC_CIRCUITS = sorted(p.parent.name for p in FIXTURES_DIR.glob("*/circuit.asc"))
HEADER = "Version 4\nSHEET 1 880 680\n"


def post(text: str, title: str | None = None) -> ImportResult:
    response = client.post("/api/import/asc", json={"text": text, "title": title})
    assert response.status_code == 200
    return ImportResult.model_validate(response.json())


@pytest.mark.parametrize("circuit", ASC_CIRCUITS)
def test_fixture_circuits_are_imported(circuit: str) -> None:
    text = (FIXTURES_DIR / circuit / "circuit.asc").read_text("utf-8", errors="replace")
    result = post(text, title=circuit)
    assert result.errors == []
    assert result.schematic is not None and result.schematic.title == circuit
    assert result.schematic.components


def test_unreadable_file_is_an_error_without_schematic() -> None:
    result = post("this is not LTspice")
    assert result.schematic is None
    assert [e.code for e in result.errors] == ["IMPORT_UNREADABLE"]
    assert "LTspice" in result.errors[0].message


def test_too_large_text_is_refused() -> None:
    # The editor sends decoded text: the 1 MiB limit of the importer must hold here too.
    result = post(HEADER + "WIRE 0 0 16 0\n" * 100_000)
    assert result.schematic is None
    assert [e.code for e in result.errors] == ["IMPORT_UNREADABLE"]
    assert "volumineux" in result.errors[0].message


def test_unknown_part_is_left_out_with_a_warning() -> None:
    text = HEADER + "SYMBOL voltage 0 0 R0\nSYMATTR InstName V1\nSYMATTR Value 5\n"
    text += "SYMBOL triode 200 0 R0\nSYMATTR InstName U1\nFLAG 0 96 0\nFLAG 0 16 out$\n"
    result = post(text)
    assert result.errors == []
    assert result.schematic is not None
    assert [c.type for c in result.schematic.components] == ["voltage_source", "ground", "label"]
    codes = [w.code for w in result.warnings]
    assert codes[0] == "IMPORT_SKIPPED" and "triode" in result.warnings[0].message
    assert "IMPORT_CHANGED" in codes  # "out$" renamed


def test_analysis_comes_with_the_schematic() -> None:
    text = HEADER + "SYMBOL voltage 0 0 R0\nSYMATTR InstName V1\nSYMATTR Value 5\n"
    text += "FLAG 0 96 0\nTEXT 0 0 Left 2 !.op\n"
    result = post(text)
    assert result.analysis is not None and result.analysis.kind == "op"


def test_missing_text_is_a_validation_error() -> None:
    assert client.post("/api/import/asc", json={}).status_code == 422


# --- Translation parameters (Diagnostic.params, #521) ---------------------------------------

APP_DIR = Path(__file__).resolve().parents[1] / "app" / "importers"

# Every case the editor translates (frontend/src/i18n/diagnostics.ts): a new message of the
# importer must be added here and there.
CHANGED_VARIANTS = {
    "param_unresolved", "params_replaced", "renamed_taken", "renamed_prefix", "node_renamed",
    "label_on_ground", "labels_merged", "inductor_rser", "spice_line_ignored", "opamp_generic",
    "no_value", "cycles_ignored", "model_generic", "model_replaced", "model_closest",
    "ic_part_ignored", "ic_unknown_node",
    "zener_ideal", "zener_ideal_name",
    "tran_start_ignored",
    "opamp_pinout", "opamp_extra_pin",
    "directive_ignored", "directive_unreadable", "several_analyses",
    "dc_linear_only", "dc_temperature", "dc_first_sweep", "ac_sweep_unsupported", "ac_bad_range",
    "ac_per_decade", "ac_no_source", "ac_many_sources",
    "coupled_transformer", "coupling_rounded", "coupling_weak", "coupling_many", "coupling_taken",
}  # fmt: skip
SKIPPED_VARIANTS = {
    "unknown_symbol", "bad_orientation", "unsupported_waveform", "controlled_value",
    "controlling_source", "controlling_missing", "behavioral_value", "behavioral_missing",
}  # fmt: skip
UNREADABLE_VARIANTS = {
    "too_large", "bad_coordinates", "not_asc", "incomplete_wire", "incomplete_flag",
    "incomplete_symbol",
}  # fmt: skip


def _variants(path: Path, call: str) -> set[str]:
    """The `variant` (2nd argument) of every call to `call` in a source file."""
    found = set()
    for node in ast.walk(ast.parse(path.read_text("utf-8"))):
        if isinstance(node, ast.Call):
            name = node.func.attr if isinstance(node.func, ast.Attribute) else ""
            name = name or (node.func.id if isinstance(node.func, ast.Name) else "")
            if name == call:
                variant = node.args[1]
                assert isinstance(variant, ast.Constant), ast.unparse(node)
                found.add(variant.value)
    return found


def test_every_importer_message_has_a_known_variant() -> None:
    assert _variants(APP_DIR / "asc.py", "warn") == CHANGED_VARIANTS
    assert _variants(APP_DIR / "asc.py", "skip") == SKIPPED_VARIANTS
    assert _variants(APP_DIR / "asc_reader.py", "AscFormatError") == UNREADABLE_VARIANTS


@pytest.mark.parametrize(
    ("text", "params"),
    [
        ("this is not LTspice", {"variant": "not_asc"}),
        (HEADER + "WIRE 0 0 16\n", {"variant": "incomplete_wire", "line": 3}),
        (HEADER + "FLAG 0 x 0\n", {"variant": "bad_coordinates", "line": 3}),
    ],
)
def test_unreadable_file_says_why(text: str, params: dict[str, object]) -> None:
    assert post(text).errors[0].params == params


def test_warnings_carry_their_values() -> None:
    text = HEADER + "SYMBOL voltage 0 0 R0\nSYMATTR InstName V1\nSYMATTR Value SFFM(0 1 1k)\n"
    text += "SYMBOL triode 200 0 R0\nSYMATTR InstName U1\n"
    text += "SYMBOL res 300 0 R0\nSYMATTR InstName 7\nSYMATTR Value 1k\n"
    text += "FLAG 0 96 0\nFLAG 0 16 out$\nTEXT 0 0 Left 2 !.four 1k V(out)\n"
    result = post(text)
    params = {w.params["variant"]: (w.code, w.params) for w in result.warnings}
    assert params["unsupported_waveform"] == (
        "IMPORT_SKIPPED",
        {"variant": "unsupported_waveform", "name": "V1", "waveform": "SFFM"},
    )
    assert params["unknown_symbol"] == (
        "IMPORT_SKIPPED",
        {"variant": "unknown_symbol", "symbol": "triode", "name": "U1"},
    )
    assert params["renamed_prefix"][1] == {
        "variant": "renamed_prefix", "name": "7", "new_name": "R7", "prefix": "R",
    }  # fmt: skip
    assert params["node_renamed"][1] == {
        "variant": "node_renamed", "node": "out$", "new_name": "out_",
    }  # fmt: skip
    assert params["directive_ignored"][1] == {
        "variant": "directive_ignored", "directive": ".four 1k V(out)",
    }  # fmt: skip


@pytest.mark.parametrize("circuit", ASC_CIRCUITS)
def test_every_warning_has_params(circuit: str) -> None:
    text = (FIXTURES_DIR / circuit / "circuit.asc").read_text("utf-8", errors="replace")
    for warning in post(text).warnings:
        assert warning.params["variant"] in CHANGED_VARIANTS | SKIPPED_VARIANTS
