"""LTspice coupled inductors ('K1 L1 L2 1') become a Psice transformer on import (#613)."""

import pytest

from app.engines import run_simulation
from app.importers.asc import AscImport, import_asc
from app.models import TranAnalysis
from app.netlist.generate import generate_netlist
from tests.test_import_asc import has_ngspice

HEADER = "Version 4\nSHEET 1 880 680\n"


def mains(k_line: str = "K1 L1 L2 1", ls: str = "100m", extra: str = "") -> str:
    """230 V peak, 50 Hz on L1 (10 H); L2 drives 1 kOhm, node 'sec'; both grounded below."""
    return (
        HEADER
        + "\n".join(
            [
                "WIRE 0 16 116 16",  # V1+ -> L1 pin 1
                "WIRE 316 16 416 16",  # L2 pin 1 -> R1
                "FLAG 0 96 0",
                "FLAG 116 96 0",
                "FLAG 316 96 0",
                "FLAG 416 96 0",
                "FLAG 316 16 sec",
                "SYMBOL voltage 0 0 R0",
                "SYMATTR InstName V1",
                "SYMATTR Value SINE(0 230 50)",
                "SYMBOL ind 100 0 R0",
                "SYMATTR InstName L1",
                "SYMATTR Value 10",
                "SYMBOL ind 300 0 R0",
                "SYMATTR InstName L2",
                f"SYMATTR Value {ls}",
                "SYMBOL res 400 0 R0",
                "SYMATTR InstName R1",
                "SYMATTR Value 1k",
                f"TEXT 0 200 Left 2 !{k_line}",
                "TEXT 0 232 Left 2 !.tran 40m",
                extra,
            ]
        )
        + "\n"
    )


def parts(result: AscImport) -> dict[str, dict]:
    return {c.name: {"type": c.type, **c.params} for c in result.schematic.components if c.name}


def test_two_coupled_inductors_become_a_transformer() -> None:
    result = import_asc(mains())
    found = parts(result)
    assert "L1" not in found and "L2" not in found
    assert found["K1"] == {"type": "transformer", "ratio": "10", "inductance": "10"}
    assert result.warning_params == [
        {"variant": "coupled_transformer", "name": "K1", "primary": "L1", "secondary": "L2",
         "ratio": "10", "inductance": "10"},
    ]  # fmt: skip
    # P1 / S1 are the first pins of L1 / L2 (the dotted ends): on V1+ and on 'sec'.
    lines = generate_netlist(result.schematic, result.analysis).netlist.splitlines()
    xk1 = next(line for line in lines if line.startswith("XK1 "))
    assert xk1.split()[3] == "sec" and xk1.split()[4] == "0"


def test_names_are_not_case_sensitive() -> None:
    assert parts(import_asc(mains("k1 l1 l2 1")))["k1"]["type"] == "transformer"


def test_a_step_up_ratio() -> None:
    assert parts(import_asc(mains(ls="40")))["K1"]["ratio"] == "500m"


def test_a_coupling_below_1_is_rounded_with_a_warning() -> None:
    result = import_asc(mains("K1 L1 L2 0.98"))
    assert parts(result)["K1"]["type"] == "transformer"
    assert {"variant": "coupling_rounded", "name": "K1", "coupling": "0.98"} in (
        result.warning_params
    )


def test_a_loose_coupling_says_why() -> None:
    result = import_asc(mains("K1 L1 L2 0.9"))
    assert parts(result)["L1"]["type"] == "inductor"
    assert result.warning_params == [{"variant": "coupling_weak", "name": "K1", "coupling": "0.9"}]


def test_more_than_two_inductors_says_why() -> None:
    extra = "SYMBOL ind 600 0 R0\nSYMATTR InstName L3\nSYMATTR Value 1"
    result = import_asc(mains("K1 L1 L2 L3 1", extra=extra))
    assert parts(result)["L1"]["type"] == "inductor"
    assert result.warning_params == [{"variant": "coupling_many", "name": "K1"}]


def test_a_ratio_is_rounded_to_4_digits() -> None:
    assert parts(import_asc(mains(ls="5")))["K1"]["ratio"] == "1.414"


@pytest.mark.parametrize(
    "k_line",
    [
        "K1 L1 Lx 1",  # no such inductor
        "K1 L1 L1 1",
        "K1 L1 L2 {k}",
    ],
)
def test_other_couplings_leave_the_inductors(k_line: str) -> None:
    result = import_asc(mains(k_line))
    found = parts(result)
    assert (found["L1"]["type"], found["L2"]["type"]) == ("inductor", "inductor")
    assert {"variant": "directive_ignored", "directive": k_line} in result.warning_params


def test_an_inductance_that_is_not_a_number() -> None:
    result = import_asc(mains(ls="{L}"))
    assert parts(result)["L2"]["type"] == "inductor"


def test_one_inductor_in_one_transformer_only() -> None:
    result = import_asc(mains(extra="TEXT 0 264 Left 2 !K2 L1 L2 1"))
    assert [c.type for c in result.schematic.components].count("transformer") == 1
    assert {"variant": "coupling_taken", "name": "K2", "inductor": "L1"} in result.warning_params


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_imported_transformer_gives_23_v_peak() -> None:
    # The criterion of #613, through the import: 10 H / 100 mH is a 10:1 ratio.
    result = import_asc(mains())
    analysis = TranAnalysis(stop_time=40e-3, max_step=50e-6)
    netlist = generate_netlist(result.schematic, analysis)
    assert netlist.errors == []
    simulation = run_simulation(netlist, analysis)
    sec = next(t for t in simulation.traces if t.net == "sec").values
    assert max(sec) == pytest.approx(23, rel=0.01)
