"""LTspice controlled sources E, G, F and H on .asc import (#615)."""

import pytest

from app.engines import run_simulation
from app.importers.asc import AscImport, import_asc
from app.models import DcAnalysis, OpAnalysis
from app.netlist.generate import generate_netlist
from tests.test_import_asc import has_ngspice

HEADER = "Version 4\nSHEET 1 880 680\n"


def asc(*lines: str) -> str:
    return HEADER + "\n".join(lines) + "\n"


def by_name(result: AscImport) -> dict[str, dict]:
    return {c.name: {"type": c.type, **c.params} for c in result.schematic.components if c.name}


def vcvs(value: str = "10", symbol: str = "e", name: str = "E1") -> str:
    """V1 = 1 V on the control pins of E1 (c- grounded); E1's output is 'out'."""
    return asc(
        "WIRE 0 16 152 32",
        "FLAG 0 96 0",
        "FLAG 152 80 0",
        "FLAG 200 96 0",
        "FLAG 200 16 out",
        "SYMBOL voltage 0 0 R0",
        "SYMATTR InstName V1",
        "SYMATTR Value 1",
        f"SYMBOL {symbol} 200 0 R0",
        f"SYMATTR InstName {name}",
        f"SYMATTR Value {value}",
        "TEXT 0 200 Left 2 !.op",
    )


def cccs(value: str = "Vs 10", ammeter: str = "0") -> str:
    """1 V -> R1 (1k) -> Vs (0 V ammeter) -> ground: 1 mA. F1 drives R2 (1k), node 'out'."""
    return asc(
        "WIRE 0 16 116 16",
        "WIRE 116 96 200 16",
        "WIRE 400 0 516 16",
        "FLAG 0 96 0",
        "FLAG 200 96 0",
        "FLAG 400 80 0",
        "FLAG 516 96 0",
        "FLAG 400 0 out",
        "SYMBOL voltage 0 0 R0",
        "SYMATTR InstName V1",
        "SYMATTR Value 1",
        "SYMBOL res 100 0 R0",
        "SYMATTR InstName R1",
        "SYMATTR Value 1k",
        "SYMBOL voltage 200 0 R0",
        "SYMATTR InstName Vs",
        f"SYMATTR Value {ammeter}",
        "SYMBOL f 400 0 R0",
        "SYMATTR InstName F1",
        f"SYMATTR Value {value}",
        "SYMBOL res 500 0 R0",
        "SYMATTR InstName R2",
        "SYMATTR Value 1k",
        "TEXT 0 200 Left 2 !.op",
    )


# --- E and G -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("symbol", "psice_type", "param"),
    [
        ("e", "vcvs", "gain"),
        ("e2", "vcvs", "gain"),
        ("g", "vccs", "transconductance"),
        ("g2", "vccs", "transconductance"),
    ],  # fmt: skip
)
def test_voltage_controlled_sources(symbol: str, psice_type: str, param: str) -> None:
    name = symbol[0].upper() + "1"
    result = import_asc(vcvs("2.5", symbol, name))
    assert (result.errors, result.warnings) == ([], [])
    part = by_name(result)[name]
    assert (part["type"], part[param]) == (psice_type, "2.5")


def test_unset_value_is_the_default_gain() -> None:
    result = import_asc(vcvs("E"))
    assert by_name(result)["E1"]["gain"] == "10"
    assert result.warning_params == [{"variant": "no_value", "name": "E1"}]


@pytest.mark.parametrize("value", ["Laplace=1/(1+s)", "table=(0 0 1 1)", "POLY(1) 0 0 1"])
def test_expressions_are_left_out(value: str) -> None:
    result = import_asc(vcvs(value))
    assert "E1" not in by_name(result)
    assert result.error_params == [{"variant": "controlled_value", "name": "E1", "value": value}]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_imported_e_gives_10_times_the_control_voltage() -> None:
    # The acceptance criterion of #615, through the import.
    result = import_asc(vcvs("10"))
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert netlist.errors == []
    simulation = run_simulation(netlist, OpAnalysis())
    out = next(t for t in simulation.traces if t.net == "out")
    assert out.values == [pytest.approx(10)]


# --- F and H -------------------------------------------------------------------------------


def test_f_takes_the_place_of_its_0_v_ammeter() -> None:
    result = import_asc(cccs())
    assert result.errors == []
    parts = by_name(result)
    assert "Vs" not in parts  # Psice's F has its own 0 V source between c+ and c-
    assert (parts["F1"]["type"], parts["F1"]["gain"]) == ("cccs", "10")
    lines = generate_netlist(result.schematic, OpAnalysis()).netlist.splitlines()
    f1 = next(line for line in lines if line.startswith("F1 "))
    # Control current through the internal source, from R1's end to ground, like Vs.
    v_internal = next(line for line in lines if line.startswith("V__psice_F1 "))
    assert v_internal.split()[2] == "0"
    assert f1.split()[1:3] == ["out", "0"]


def test_h_too() -> None:
    text = cccs("Vs 1k").replace("SYMBOL f 400 0 R0", "SYMBOL h 400 -16 R0")
    text = text.replace("InstName F1", "InstName H1")
    result = import_asc(text)
    assert by_name(result)["H1"]["transresistance"] == "1k"


@pytest.mark.parametrize(
    ("value", "ammeter", "variant"),
    [
        ("V1 10", "0", "controlling_source"),  # V1 is 1 V: removing it would change the circuit
        ("Vs 10", "5", "controlling_source"),
        ("Vx 10", "0", "controlling_source"),  # no such source
        ("R1 10", "0", "controlling_source"),  # not a voltage source
        ("F", "0", "controlled_value"),  # nothing set
        ("Vs {k}", "0", "controlled_value"),
        ("POLY(1) Vs 0 10", "0", "controlled_value"),
    ],
)
def test_f_without_a_usable_ammeter_is_left_out(value: str, ammeter: str, variant: str) -> None:
    result = import_asc(cccs(value, ammeter))
    parts = by_name(result)
    assert "F1" not in parts
    assert "Vs" in parts  # kept: nothing took its place
    assert [p["variant"] for p in result.error_params] == [variant]


def test_one_ammeter_for_one_f_only() -> None:
    # Two F on the same 0 V source would put two 0 V sources in parallel: the second is out.
    text = cccs().replace("TEXT 0 200", "SYMBOL f 600 0 R0\nSYMATTR InstName F2\n"
                          "SYMATTR Value Vs 2\nTEXT 0 200")  # fmt: skip
    result = import_asc(text)
    assert "F1" in by_name(result)
    assert result.error_params == [{"variant": "controlling_source", "name": "F2", "source": "Vs"}]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_imported_f_simulates_like_ltspice() -> None:
    result = import_asc(cccs())
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert netlist.errors == []
    simulation = run_simulation(netlist, OpAnalysis())
    out = next(t for t in simulation.traces if t.net == "out")
    # 1 mA through the ammeter, gain 10: 10 mA in R2 (1k). In SPICE, F1's current goes from
    # 'out' through F1 to ground, so 'out' is at -10 V, as in LTspice.
    assert out.values == [pytest.approx(-10)]


def test_f_placed_without_value_says_the_controlling_source_is_missing() -> None:
    result = import_asc(cccs().replace("SYMATTR Value Vs 10\n", ""))
    assert "F1" not in by_name(result)
    assert result.error_params == [{"variant": "controlling_missing", "name": "F1"}]
    assert all(w["variant"] != "no_value" for w in result.warning_params)  # no default "10"


def test_a_source_swept_by_dc_is_not_an_ammeter() -> None:
    result = import_asc(cccs().replace("!.op", "!.dc Vs 0 1m 0.1m"))
    assert "Vs" in by_name(result) and "F1" not in by_name(result)
    assert result.error_params == [{"variant": "controlling_source", "name": "F1", "source": "Vs"}]
    assert isinstance(result.analysis, DcAnalysis)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_imported_g_drives_its_current_the_ltspice_way() -> None:
    # 1 V on c+, 1 mS: LTspice pushes 1 mA out of the top pin (-) into 1 kOhm: +1 V.
    text = vcvs("1m", symbol="g", name="G1").replace(
        "TEXT 0 200",
        "WIRE 200 16 316 16\nFLAG 316 96 0\nSYMBOL res 300 0 R0\nSYMATTR InstName R1\n"
        "SYMATTR Value 1k\nTEXT 0 200",
    )
    result = import_asc(text)
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert netlist.errors == []
    out = next(t for t in run_simulation(netlist, OpAnalysis()).traces if t.net == "out")
    assert out.values == [pytest.approx(1)]
