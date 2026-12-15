"""Regressions found by the S11-12 backend audit (#697): each case used to be refused too late
(a model file running 'shell') or to crash with an HTTP 500 instead of a Diagnostic."""

import json
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import library as library_route
from app.importers.asc import import_asc
from app.importers.asc_reader import AscFormatError, decode, read_asc
from app.main import app
from app.models import AcAnalysis, SimulationResult, Trace, TranAnalysis
from app.netlist import library as library_module
from app.netlist.checks import minimum_points
from app.netlist.leds import led_warnings
from app.netlist.library import MODEL_DIRECTIVES, check_engine_rules, install_model_file
from tests.test_import_coupled import mains
from tests.test_led_warnings import led_circuit

FIXTURES = Path(__file__).parents[2] / "shared" / "fixtures"
client = TestClient(app)


# --- Model files: what the engine refuses is refused when the file is loaded ----------------


@pytest.mark.parametrize(
    "text",
    [
        "shell calc.exe",
        "SHELL del x",
        ".subckt X a b\nshell calc.exe\n.ends X",
        ".include C:/secret.lib",
        ".control\nshell calc\n.endc",
        ".subckt X a b\n.tran 1m\n.ends X",
        ".model Q1 NPN\rshell calc",  # a lone \r ends a line for ngspice (review of #704)
        ".model Q1 NPN\r\n.include x.lib",
        # A word cut by a '+' with no space after it, seen whole as runner.py does (#710).
        ".subckt X a b\nsh\n+ell calc\n.ends X",
        ".subckt X a b\n.model QX d\n+ummy(a=1)\n.ends X",
        "+shell calc",  # a '+' line with nothing before it is still checked
    ],
)
def test_a_model_text_cannot_run_a_command(text: str) -> None:
    with pytest.raises(ValueError, match="not allowed"):
        check_engine_rules("x.json", text)


@pytest.mark.parametrize(
    "text",
    [
        ".subckt X a b\nQ1 a b 0 QX\n.model QX\n+ NPN(Bf=100)\n.ends X",  # type on line 2
        ".model QX\n* a comment inside\n+ NPN(Bf=100)",
        ".subckt X a b\nR1 a\n+ b 1k\n.ends X",
    ],
)
def test_a_line_continued_with_plus_is_checked_whole(text: str) -> None:
    check_engine_rules("x.json", text)


def test_a_continued_model_of_a_refused_type_is_refused() -> None:
    with pytest.raises(ValueError, match="model type 'xyz'"):
        check_engine_rules("x.json", ".model QY\n+ XYZ(a=1)")


def test_a_switch_is_still_an_element() -> None:
    check_engine_rules("x.json", ".subckt X a b c d\nS1 a b c d SW1\n.model SW1 SW\n.ends X")


def test_model_directives_are_accepted_by_the_runner() -> None:
    from app.engines import runner

    assert MODEL_DIRECTIVES <= runner._ALLOWED_DOT_DIRECTIVES


def test_two_installs_at_once_are_done_one_after_the_other(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PSICE_MODELS_DIR", str(tmp_path))
    inside, overlap = 0, False
    original = library_module.load_library

    def slow_load():  # type: ignore[no-untyped-def]
        nonlocal inside, overlap
        inside += 1
        overlap = overlap or inside > 1
        threading.Event().wait(0.05)
        inside -= 1
        return original()

    monkeypatch.setattr(library_module, "load_library", slow_load)
    text = (
        '{"type": "npn", "models": '
        '[{"value": "Q_T%d", "label": "T", "text": ".model Q_T%d NPN(Bf=100)"}]}'
    )
    threads = [
        threading.Thread(target=install_model_file, args=(text % (n, n), f"t{n}.json"))
        for n in range(3)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    library_module.get_library.cache_clear()
    assert not overlap
    assert sorted(p.name for p in tmp_path.iterdir()) == ["t0.json", "t1.json", "t2.json"]


def test_the_public_library_is_built_once_for_many_threads() -> None:
    library_route._public = None
    views: list[bytes] = []
    threads = [
        threading.Thread(target=lambda: views.append(library_route._public_view()[0]))
        for _ in range(8)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(views) == 8 and all(view is views[0] for view in views)


# --- Analyses: numbers too large give BAD_VALUE, not an HTTP 500 ----------------------------


def lowpass() -> tuple[dict, str]:
    """The low-pass fixture and the id of its AC input source."""
    folder = FIXTURES / "lowpass_ac"
    analysis = json.loads((folder / "analysis.json").read_text(encoding="utf-8"))
    return json.loads((folder / "schematic.json").read_text(encoding="utf-8")), analysis[
        "input_source_id"
    ]


@pytest.mark.parametrize(
    "analysis",
    [
        {"kind": "tran", "stop_time": 1e-3, "points": 10**400},
        {
            "kind": "ac",
            "input_source_id": "V1",
            "start_frequency": 1,
            "stop_frequency": 1e3,
            "points_per_decade": 10**400,
        },
    ],  # fmt: skip
)
def test_a_huge_number_of_points_is_a_bad_value(analysis: dict) -> None:
    schematic, source = lowpass()
    if analysis["kind"] == "ac":
        analysis["input_source_id"] = source
    response = client.post("/api/netlist", json={"schematic": schematic, "analysis": analysis})
    assert response.status_code == 200
    assert [e["code"] for e in response.json()["errors"]] == ["BAD_VALUE"]


def test_an_ac_range_over_600_decades_is_counted() -> None:
    analysis = AcAnalysis(
        input_source_id="v1", start_frequency=1e-300, stop_frequency=1e300, points_per_decade=1
    )
    assert minimum_points(analysis) == pytest.approx(601)


def test_a_tran_with_many_points_is_still_counted() -> None:
    assert minimum_points(TranAnalysis(stop_time=1, points=10**6)) == pytest.approx(10**6)


# --- LTspice import ------------------------------------------------------------------------


def test_coupled_inductors_with_an_infinite_ratio_stay_inductors() -> None:
    result = import_asc(mains(ls="1e-320"))  # 10 H / 1e-320 H overflows to inf
    assert all(c.type != "transformer" for c in result.schematic.components)


@pytest.mark.parametrize("data", [b"\xff\xfeV\x00e", b"V\x00\x00\xd8"])
def test_broken_utf16_is_not_an_asc_file(data: bytes) -> None:
    with pytest.raises(AscFormatError) as error:
        decode(data)
    assert error.value.params["variant"] == "not_asc"


def test_a_utf8_bom_is_skipped() -> None:
    assert read_asc("\ufeffVersion 4\nSHEET 1 880 680\n").symbols == []


# --- LED warnings --------------------------------------------------------------------------


def test_led_traces_without_values_give_no_warning() -> None:
    traces = [
        Trace(name="i(D1)", kind="current", unit="A", component_id="d1", values=[]),
        Trace(name="v(a)", kind="voltage", unit="V", net="a", values=[]),
    ]
    empty = SimulationResult(analysis="op", traces=traces)
    assert led_warnings(led_circuit("5", "1k"), empty) == []


def test_a_comment_inside_a_root_model_is_accepted() -> None:
    from app.netlist.library import check_model

    check_model("npn", "QX", ".model QX\n* a comment inside\n+ NPN(Bf=100)")
