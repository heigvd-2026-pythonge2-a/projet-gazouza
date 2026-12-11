"""Controlled sources E, G, F, H (#615): library, netlist and ngspice."""

import pytest

from app.engines import run_simulation
from app.models import OpAnalysis, Schematic
from app.netlist.generate import generate_netlist
from app.netlist.library import get_library
from tests.test_spice_models import has_ngspice, part, wire

TYPES = ("vcvs", "vccs", "cccs", "ccvs")


def circuit(psice_type: str, name: str, **params: str) -> Schematic:
    """1 V -> R1 (1k) -> c+, c- to ground (1 mA, 1 V on 'in'); the output on R2 (1k), '-' to
    ground: v(out) is what the source gives."""
    components = [
        part("v", "voltage_source", "V1", waveform="dc", dc="1"),
        part("r1", "resistor", "R1", resistance="1k"),
        part("r2", "resistor", "R2", resistance="1k"),
        part("g", "ground"),
        part("x", psice_type, name, **params),
        part("l", "label", net="out"),
        part("li", "label", net="in"),
    ]
    wires = [
        wire("w1", "v.+", "r1.1"),
        wire("w2", "v.-", "g.1"),
        wire("w3", "r1.2", "x.c+"),
        wire("w4", "x.c-", "g.1"),
        wire("w5", "x.+", "r2.1"),
        wire("w6", "r2.2", "g.1"),
        wire("w7", "x.-", "g.1"),
        wire("w8", "x.+", "l.1"),
        wire("w9", "r1.2", "li.1"),
    ]
    return Schematic.model_validate({"components": components, "wires": wires})


@pytest.mark.parametrize("psice_type", TYPES)
def test_four_pins_output_then_control(psice_type: str) -> None:
    entry = get_library()[psice_type]
    assert [p.name for p in entry.pins] == ["+", "-", "c+", "c-"]
    assert len(entry.params) == 1


@pytest.mark.parametrize(
    ("psice_type", "name", "params", "lines"),
    [
        ("vcvs", "E1", {"gain": "10"}, ["E1 out 0 in 0 10"]),
        ("vccs", "G1", {"transconductance": "1m"}, ["G1 out 0 in 0 1m"]),
        # F and H: a 0 V source between c+ and c- carries the controlling current.
        ("cccs", "F1", {"gain": "10"}, ["F1 out 0 V__psice_F1 10", "V__psice_F1 in 0 0"]),
        ("ccvs", "H1", {"transresistance": "1k"}, ["H1 out 0 V__psice_H1 1k",
                                                    "V__psice_H1 in 0 0"]),
    ],
)  # fmt: skip
def test_netlist_lines(psice_type: str, name: str, params: dict, lines: list[str]) -> None:
    result = generate_netlist(circuit(psice_type, name, **params), OpAnalysis())
    assert (result.errors, result.warnings) == ([], [])
    netlist = result.netlist.splitlines()
    assert all(line in netlist for line in lines)
    assert result.components[name] == "x"


@pytest.mark.parametrize("psice_type", TYPES)
def test_defaults_are_valid(psice_type: str) -> None:
    entry = get_library()[psice_type]
    params = {p.name: p.default for p in entry.params}
    name = f"{entry.prefix}1"
    assert generate_netlist(circuit(psice_type, name, **params), OpAnalysis()).errors == []


@pytest.mark.parametrize("psice_type", TYPES)
def test_name_needs_the_prefix(psice_type: str) -> None:
    entry = get_library()[psice_type]
    params = {p.name: p.default for p in entry.params}
    result = generate_netlist(circuit(psice_type, "X1", **params), OpAnalysis())
    assert [e.code for e in result.errors] == ["BAD_PREFIX"]


def test_bad_gain_is_a_bad_value() -> None:
    result = generate_netlist(circuit("vcvs", "E1", gain="dix"), OpAnalysis())
    assert [(e.code, e.params["param"]) for e in result.errors] == [("BAD_VALUE", "gain")]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(
    ("psice_type", "name", "params", "out"),
    [
        ("vcvs", "E1", {"gain": "10"}, 10.0),  # 10 x 1 V
        ("ccvs", "H1", {"transresistance": "1k"}, 1.0),  # 1k x 1 mA
        # G and F: the current flows in the source from + to -, so out of R2 into '+'.
        ("vccs", "G1", {"transconductance": "1m"}, -1.0),  # -(1 mS x 1 V) x 1k
        ("cccs", "F1", {"gain": "10"}, -10.0),  # -(10 x 1 mA) x 1k
    ],
)
def test_output_with_ngspice(psice_type: str, name: str, params: dict, out: float) -> None:
    netlist = generate_netlist(circuit(psice_type, name, **params), OpAnalysis())
    result = run_simulation(netlist, OpAnalysis())
    assert result.errors == []
    voltages = {t.net: t.values[0] for t in result.traces if t.kind == "voltage"}
    assert voltages["out"] == pytest.approx(out)
    # E, G: the control takes no current (1 V on 'in'); F, H: it is a wire (0 V on 'in').
    assert voltages["in"] == pytest.approx(1.0 if psice_type in ("vcvs", "vccs") else 0.0)
    # The 0 V sense source of F and H is an internal detail: no trace of its own.
    assert not any("psice" in t.name.lower() for t in result.traces)
