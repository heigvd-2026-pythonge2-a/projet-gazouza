"""Transformer (#613): two coupled inductors in a subcircuit, from its ratio."""

import pytest

from app.engines import run_simulation
from app.models import AcAnalysis, Schematic, TranAnalysis
from app.netlist.generate import generate_netlist
from tests.test_spice_models import has_ngspice, part, wire

TRAN = TranAnalysis(stop_time=60e-3, max_step=50e-6)  # 3 periods of 50 Hz


def mains(ratio: str = "10", inductance: str = "10", name: str = "T1") -> Schematic:
    """230 V peak, 50 Hz on the primary ('pri'); 1 kOhm on the secondary ('sec')."""
    sine = {"offset": "0", "amplitude": "230", "frequency": "50", "sin_delay": "0",
            "damping": "0", "phase": "0"}  # fmt: skip
    components = [
        part("v", "voltage_source", "V1", waveform="sin", **sine),
        part("t", "transformer", name, ratio=ratio, inductance=inductance),
        part("r", "resistor", "R1", resistance="1k"),
        part("g", "ground"),
        part("l", "label", net="sec"),
        part("lp", "label", net="pri"),
    ]
    wires = [
        wire("w1", "v.+", "t.P1"),
        wire("w2", "v.-", "g.1"),
        wire("w3", "t.P2", "g.1"),
        wire("w4", "t.S1", "r.1"),
        wire("w5", "r.2", "g.1"),
        wire("w6", "t.S2", "g.1"),
        wire("w7", "t.S1", "l.1"),
        wire("w8", "t.P1", "lp.1"),
    ]
    return Schematic.model_validate({"components": components, "wires": wires})


def test_netlist_is_a_subcircuit_with_its_ratio() -> None:
    result = generate_netlist(mains(ratio="20", inductance="5"), TRAN)
    assert (result.errors, result.warnings) == ([], [])
    lines = result.netlist.splitlines()
    assert "XT1 pri 0 sec 0 PSICE_TRANSFORMER n=20 lp=5" in lines
    assert ".subckt PSICE_TRANSFORMER p1 p2 s1 s2 n=10 lp=10" in lines
    assert "Ls s1 b {lp/(n*n)}" in lines  # secondary inductance from the ratio
    assert lines.count(".ends PSICE_TRANSFORMER") == 1


def test_two_transformers_share_one_subcircuit() -> None:
    schematic = mains()
    second = part("t2", "transformer", "T2", ratio="2", inductance="1")
    schematic = Schematic.model_validate(
        {
            **schematic.model_dump(by_alias=True),
            "components": [*schematic.model_dump(by_alias=True)["components"], second],
            "wires": [
                *schematic.model_dump(by_alias=True)["wires"],
                wire("x1", "t2.P1", "t.S1"),
                wire("x2", "t2.P2", "g.1"),
                wire("x3", "t2.S1", "g.1"),
                wire("x4", "t2.S2", "g.1"),
            ],
        }
    )
    result = generate_netlist(schematic, TRAN)
    assert result.errors == []
    assert result.netlist.count(".subckt PSICE_TRANSFORMER") == 1


def test_any_name_is_allowed_like_a_subcircuit() -> None:
    # 'T' is a transmission line in SPICE: the netlist writes XT1, like U1 -> XU1.
    result = generate_netlist(mains(name="TR_ALIM"), TRAN)
    assert result.errors == []
    assert "XTR_ALIM pri 0 sec 0 PSICE_TRANSFORMER n=10 lp=10" in result.netlist.splitlines()


@pytest.mark.parametrize(("param", "value"), [("ratio", "0"), ("ratio", "-10"),
                                              ("inductance", "0"), ("ratio", "dix")])  # fmt: skip
def test_ratio_and_inductance_must_be_above_zero(param: str, value: str) -> None:
    values = {"ratio": "10", "inductance": "10", param: value}
    result = generate_netlist(mains(**values), TRAN)
    assert [(e.code, e.params["param"]) for e in result.errors] == [("BAD_VALUE", param)]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(("ratio", "peak"), [("10", 23.0), ("2", 115.0), ("0.5", 460.0)])
def test_secondary_peak_follows_the_ratio(ratio: str, peak: float) -> None:
    # The criterion of #613: 10:1 gives 23 V peak for 230 V peak.
    result = run_simulation(generate_netlist(mains(ratio=ratio), TRAN), TRAN)
    assert result.errors == []
    sec = next(t for t in result.traces if t.net == "sec").values
    last_period = sec[len(sec) // 2 :]
    assert max(last_period) == pytest.approx(peak, rel=1e-3)
    assert min(last_period) == pytest.approx(-peak, rel=1e-3)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_secondary_is_in_phase_with_the_primary() -> None:
    # P1 and S1 are the dotted ends: same sign at the same time.
    result = run_simulation(generate_netlist(mains(), TRAN), TRAN)
    sec = next(t for t in result.traces if t.net == "sec").values
    primary = next(t for t in result.traces if t.net == "pri").values
    assert all(s * p >= -1e-6 for s, p in zip(sec, primary, strict=True))


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_ac_gain_is_one_over_the_ratio() -> None:
    schematic = mains()
    source = next(c for c in schematic.components if c.id == "v")
    source.params = {"waveform": "dc", "dc": "0"}  # the AC input: 1 V at every frequency
    analysis = AcAnalysis(input_source_id="v", start_frequency=50, stop_frequency=500,
                          points_per_decade=2)  # fmt: skip
    netlist = generate_netlist(schematic, analysis)
    assert netlist.errors == []
    result = run_simulation(netlist, analysis)
    sec = next(t for t in result.traces if t.net == "sec")
    assert result.errors == []
    assert sec.values[0] == pytest.approx(0.1, rel=1e-3)
