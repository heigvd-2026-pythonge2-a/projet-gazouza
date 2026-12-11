"""PWL sources (#616): points typed as in LTspice, checked before ngspice."""

import pytest

from app.engines import run_simulation
from app.models import AcAnalysis, OpAnalysis, Schematic, TranAnalysis
from app.netlist.generate import generate_netlist
from app.netlist.pwl import MAX_POINTS, PointsError, format_points, parse_points
from tests.test_spice_models import has_ngspice, part, wire

TRAN = TranAnalysis(stop_time=2e-3, max_step=10e-6)

# --- Parsing -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "pairs"),
    [
        ("0 0 1m 5", [(0, 0), (1e-3, 5)]),
        ("0,0, 1ms,5V", [(0, 0), (1e-3, 5)]),  # commas and units, as LTspice allows
        ("  0 0\n1m 5\n 2m -5 ", [(0, 0), (1e-3, 5), (2e-3, -5)]),
        ("1u 3", [(1e-6, 3)]),  # a first time after 0: ngspice keeps 3 before it
        ("", []),
    ],
)
def test_parse_points(text: str, pairs: list[tuple[float, float]]) -> None:
    flat = [number for pair in parse_points(text) for number in pair]
    assert flat == pytest.approx([number for pair in pairs for number in pair])


@pytest.mark.parametrize(
    ("text", "variant", "params"),
    [
        ("0 0 1m five", "points_value", {"value": "five"}),
        ("0 0 1m", "points_odd", {"count": 3}),
        ("-1m 0 1m 5", "points_negative", {"value": "-1m"}),
        ("0 0 1m 5 1m 0", "points_order", {"before": "1m", "after": "1m"}),  # a vertical step
        ("0 0 2m 5 1m 0", "points_order", {"before": "2m", "after": "1m"}),
        (
            " ".join(f"{t}u 0" for t in range(MAX_POINTS + 1)),
            "points_too_many",
            {"count": MAX_POINTS + 1, "max": MAX_POINTS},
        ),
    ],
)
def test_points_ngspice_would_refuse(text: str, variant: str, params: dict) -> None:
    with pytest.raises(PointsError) as raised:
        parse_points(text)
    assert (raised.value.variant, raised.value.params) == (variant, params)


def test_format_points_writes_only_numbers() -> None:
    assert format_points(parse_points("0,0 1ms 5V 1.5m 2.2k")) == "0 0 1m 5 1.5m 2.2k"


# --- Netlist and checks --------------------------------------------------------------------


def ramp(points: str = "0 0 1m 5", source: str = "voltage_source") -> Schematic:
    """A PWL source on 1 kOhm, output 'out'."""
    components = [
        part(
            "v", source, "V1" if source == "voltage_source" else "I1", waveform="pwl", points=points
        ),  # fmt: skip
        part("r", "resistor", "R1", resistance="1k"),
        part("g", "ground"),
        part("l", "label", net="out"),
    ]
    wires = [
        wire("w1", "v.+", "r.1"),
        wire("w2", "r.2", "g.1"),
        wire("w3", "v.-", "g.1"),
        wire("w4", "v.+", "l.1"),
    ]
    return Schematic.model_validate({"components": components, "wires": wires})


def test_netlist_line() -> None:
    result = generate_netlist(ramp("0,0 1ms 5V"), TRAN)
    assert (result.errors, result.warnings) == ([], [])
    assert "V1 out 0 PWL(0 0 1m 5)" in result.netlist.splitlines()


def test_current_source_line() -> None:
    result = generate_netlist(ramp("0 0 1m 1m", "current_source"), TRAN)
    assert "I1 out 0 PWL(0 0 1m 1m)" in result.netlist.splitlines()


def test_ac_input_keeps_its_pwl() -> None:
    analysis = AcAnalysis(input_source_id="v", start_frequency=10, stop_frequency=1e3)
    result = generate_netlist(ramp(), analysis)
    assert "V1 out 0 PWL(0 0 1m 5) AC 1" in result.netlist.splitlines()


def test_bad_points_are_a_bad_value_in_french() -> None:
    result = generate_netlist(ramp("0 0 2m 5 1m 0"), TRAN)
    [error] = result.errors
    assert error.code == "BAD_VALUE"
    assert error.message == "V1 : les temps doivent croître : « 1m » vient après « 2m »."
    assert error.params["variant"] == "points_order"
    assert (error.params["before"], error.params["after"]) == ("2m", "1m")
    assert error.params["subject_name"] == "V1"


@pytest.mark.parametrize("points", ["", " ", ",", ", ,,\n"])
def test_empty_points_are_missing(points: str) -> None:
    # Not 'PWL()' in the netlist, which ngspice refuses with an unclear message.
    [error] = generate_netlist(ramp(points), TRAN).errors
    assert error.code == "MISSING_PARAM"


def test_points_are_not_checked_for_another_waveform() -> None:
    schematic = ramp("not points")
    schematic.components[0].params["waveform"] = "dc"
    schematic.components[0].params["dc"] = "5"
    assert generate_netlist(schematic, TRAN).errors == []


# --- ngspice -------------------------------------------------------------------------------


def out(schematic: Schematic, analysis=TRAN) -> tuple[list[float], list[float]]:
    result = run_simulation(generate_netlist(schematic, analysis), analysis)
    assert result.errors == []
    trace = next(t for t in result.traces if t.net == "out")
    return (result.axis.values if result.axis else [0.0]), trace.values


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice not found")
def test_ramp_from_0_to_5_v_in_1_ms() -> None:
    # The acceptance criterion of #616: a ramp 0 -> 5 V in 1 ms, then 5 V.
    times, values = out(ramp())
    for time, value in zip(times, values, strict=True):
        expected = 5 * min(time / 1e-3, 1)
        assert value == pytest.approx(expected, abs=1e-6)
    assert any(time == pytest.approx(1e-3) for time in times)  # the corner is a time point


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice not found")
def test_steps_between_levels() -> None:
    _, values = out(ramp("0 0 0.5m 0 0.501m 3 1.5m 3 1.501m -2"))
    assert values[-1] == pytest.approx(-2, abs=1e-6)
    assert max(values) == pytest.approx(3, abs=1e-6)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice not found")
def test_operating_point_takes_the_first_value() -> None:
    _, values = out(ramp("0 2 1m 5"), OpAnalysis())
    assert values == [pytest.approx(2)]
