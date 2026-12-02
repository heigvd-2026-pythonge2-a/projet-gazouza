"""Inductors (#392): a 1 mOhm series resistance, as in LTspice, so that a coil on a voltage
source simulates instead of failing with VOLTAGE_SOURCE_LOOP."""

import pytest

from app.engines import run_simulation
from app.models import OpAnalysis, Schematic, TranAnalysis
from app.netlist.generate import generate_netlist
from tests.test_opamps import has_ngspice, part, wire


def coil_on_source(**source: str) -> Schematic:
    """V1 directly on L1 (10 mH): an ideal coil would short the source."""
    return Schematic.model_validate(
        {
            "version": 2,
            "components": [
                part("v", "voltage_source", "V1", **source),
                part("l", "inductor", "L1", inductance="10m"),
                part("g", "ground"),
            ],
            "junctions": [],
            "wires": [wire("w1", "v.+", "l.1"), wire("w2", "l.2", "g.1"), wire("w3", "v.-", "g.1")],
        }
    )


DC = {"waveform": "dc", "dc": "5"}
STEP = {"waveform": "pulse", "v1": "0", "v2": "5", "delay": "0", "rise": "1n", "fall": "1n",
        "width": "1", "period": "2"}  # fmt: skip


def test_the_netlist_adds_a_hidden_series_resistance() -> None:
    result = generate_netlist(coil_on_source(**DC), OpAnalysis())
    assert result.errors == []
    lines = result.netlist.splitlines()
    assert "L1 n1 __psice_ind_L1 10m" in lines
    assert "R__psice_ind_L1 __psice_ind_L1 0 1m" in lines
    # The internal node and resistance are not part of the schematic: no trace, no target.
    assert result.components == {"V1": "v", "L1": "l"}
    assert "__psice_ind_L1" not in result.nets


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_a_coil_on_a_source_simulates() -> None:
    analysis = TranAnalysis(stop_time=1e-3, max_step=1e-5)
    result = run_simulation(generate_netlist(coil_on_source(**STEP), analysis), analysis)
    assert result.errors == []
    assert sorted(t.name for t in result.traces) == ["i(L1)", "i(V1)", "v(n1)"]
    current = next(t for t in result.traces if t.name == "i(L1)")
    assert current.values[-1] == pytest.approx(0.5, rel=1e-3)  # V/L * t = 5 / 10m * 1m


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_a_coil_on_a_dc_source_is_almost_a_short() -> None:
    result = run_simulation(generate_netlist(coil_on_source(**DC), OpAnalysis()), OpAnalysis())
    assert result.errors == []
    current = next(t for t in result.traces if t.name == "i(L1)")
    assert current.values[-1] == pytest.approx(5 / 1e-3, rel=1e-6)  # 5 V / 1 mOhm, as LTspice
